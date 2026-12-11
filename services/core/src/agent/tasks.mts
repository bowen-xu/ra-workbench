// Original core/agent/tasks.rs, c54f796: application-owned supervisor, independent of UI receipts.
// Based on Codex RunningTask; graceful cancellation never aborts durable reconciliation.
import { randomUUID } from 'node:crypto';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError, type ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import { validateChild, type SubtaskSpec } from '@research-assistant/agent-core/subtasks';
import { AgentCancellation } from './cancellation.mts';
import { reserveIdle, reserveIdleForBatch, waitForReservations } from './tasks/reservation.mts';
import { AsyncMutex } from '../storage/synchronization.mts';
import { waitOwned } from '../runtime-plugins/native/owned-task.mts';

export const MAX_TASKS = 128;
export const MAX_RECENT_RECEIPTS = 128;
export type TaskCompletion = 'Completed' | 'Canceled' | 'Failed' | 'RecoveryRequired';
const MESSAGES = {
  Unavailable: 'agent task registry unavailable',
  Closing: 'agent service is shutting down',
  Active: 'conversation already has an active task',
  Capacity: 'agent task capacity reached',
  SubtaskInvalid: 'subtask scope is invalid',
} as const;

export class TaskRegistryError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
  }
}

export interface TaskObservation {
  completion: TaskCompletion;
  diagnostic: ToolOutcomeDiagnostic | null;
}

export interface TurnClaim {
  value: boolean;
}
export type TaskOperation = (signal: AgentCancellation) => Promise<void>;
export type TaskCleanup = (completion: TaskCompletion) => Promise<TaskCompletion>;

interface TaskJoin {
  handle: Promise<TaskObservation> | null;
  result: TaskObservation | null;
}
/** Node supplies the scheduling boundary that the original Tokio handle owned. */
interface TaskRuntime {
  spawn<T>(operation: () => Promise<T>): Promise<T>;
}
const NODE_TASK_RUNTIME: TaskRuntime = { spawn: operation => Promise.resolve().then(operation) };

export class TaskEntry {
  finished = false;
  private cancellationRequest: Promise<void> | null = null;
  readonly join: AsyncMutex<TaskJoin>;
  constructor(readonly runId: string, readonly turnId: string | null, readonly turnOwned: TurnClaim, readonly cancellation: AgentCancellation, handle: Promise<TaskObservation>) {
    // The registry retains the same joined completion even when all waiters leave.
    const owned = handle.then(result => {
      this.finished = true;
      return result;
    }, (): TaskObservation => {
      this.finished = true;
      return { completion: 'RecoveryRequired', diagnostic: null };
    });
    this.join = new AsyncMutex({ handle: owned, result: null });
  }
  cancellationRequested(): boolean {
    return this.cancellationRequest !== null || this.cancellation.isCancelled();
  }
  requestCancellation(): Promise<void> {
    // Node cannot block the registry while a claimed commit retains its gate.
    // Retain the request now so later child admission observes the same stop.
    if (this.cancellationRequest === null) {
      this.cancellationRequest = this.cancellation.cancel();
      // Keep a rejection owned until wait observes this exact request.
      this.cancellationRequest.catch(() => undefined);
    }
    return this.cancellationRequest;
  }
  async wait(signal?: AbortSignal): Promise<TaskObservation> {
    const guard = await this.join.acquire(signal);
    try {
      const task = guard.value;
      if (task.result === null) {
        const result: TaskObservation = task.handle === null ? { completion: 'RecoveryRequired', diagnostic: null } : await waitOwned(task.handle, signal);
        task.handle = null;
        task.result = result;
      }
      if (this.cancellationRequest !== null) {
        await waitOwned(this.cancellationRequest, signal);
      }
      return { ...task.result };
    } finally {
      guard.release();
    }
  }
}

export class TaskReceipt {
  constructor(readonly entry: TaskEntry) { }
  runId(): string {
    return this.entry.runId;
  }
  turnId(): string | null {
    return this.entry.turnId;
  }
  isFinished(): boolean {
    return this.entry.finished;
  }
  async wait(signal?: AbortSignal): Promise<TaskCompletion> {
    return (await this.entry.wait(signal)).completion;
  }
  observe(signal?: AbortSignal): Promise<TaskObservation> {
    return this.entry.wait(signal);
  }
}

export class RegistryState {
  closing = false;
  readonly tasks = new Map<ConversationId, TaskEntry>();
  readonly recent: [ConversationId, TaskEntry][] = [];
  readonly reservations = new Set<ConversationId>();
  readonly batchReservations = new Set<ConversationId>();
  readonly children = new Map<ConversationId, Set<ConversationId>>();
}

export class AgentTaskRegistry implements Disposable {
  readonly state = new RegistryState();
  readonly reservationWaiters = new Set<() => void>();
  constructor(private readonly runtime: TaskRuntime | null = NODE_TASK_RUNTIME) { }
  static retainFinished(state: RegistryState): void {
    const finished: [ConversationId, TaskEntry][] = [];
    for (const [id, task] of state.tasks) {
      if (task.finished) {
        finished.push([id, task]);
        state.tasks.delete(id);
      }
    }
    for (const entry of finished) {
      if (state.recent.length === MAX_RECENT_RECEIPTS)
        state.recent.shift();
      state.recent.push(entry);
    }
  }
  findReceipt(conversation: ConversationId, run: string): TaskReceipt | null {
    const current = this.state.tasks.get(conversation);
    const entry = current?.runId === run ? current : this.state.recent.find(([id, task]) => id === conversation && task.runId === run)?.[1];
    return entry === undefined ? null : new TaskReceipt(entry);
  }
  findTurnReceipt(conversation: ConversationId, turn: string): TaskReceipt | null {
    const current = this.state.tasks.get(conversation);
    const matches = [
      ...(current ? [current] : []),
      ...this.state.recent.filter(([id]) => id === conversation).map(([, task]) => task),
    ].filter(task => task.turnId === turn && task.turnOwned.value);
    return matches.length === 1 ? new TaskReceipt(matches[0]!) : null;
  }
  static pruneLineage(state: RegistryState): void {
    const active = new Set([...state.tasks].filter(([, task]) => !task.finished).map(([id]) => id));
    for (const [parent, children] of state.children) {
      if (!active.has(parent)) {
        state.children.delete(parent);
        continue;
      }
      for (const child of children)
        if (!active.has(child))
          children.delete(child);
      if (children.size === 0)
        state.children.delete(parent);
    }
  }
  static reaches(state: RegistryState, start: ConversationId, target: ConversationId): boolean {
    const pending = new Set(state.children.get(start) ?? []);
    while (pending.size !== 0) {
      const next = pending.values().next().value!;
      pending.delete(next);
      if (next === target)
        return true;
      for (const descendant of state.children.get(next) ?? []) {
        pending.add(descendant);
      }
    }
    return false;
  }
  static cancelDescendants(state: RegistryState, conversation: ConversationId): void {
    const pending = new Set(state.children.get(conversation) ?? []);
    while (pending.size !== 0) {
      const child = pending.values().next().value!;
      pending.delete(child);
      void state.tasks.get(child)?.requestCancellation();
      for (const descendant of state.children.get(child) ?? []) {
        pending.add(descendant);
      }
    }
  }
  hasActive(conversation: ConversationId): boolean {
    const task = this.state.tasks.get(conversation);
    return task !== undefined && !task.finished;
  }
  linkChild(parent: ConversationId, child: ConversationId): void {
    const state = this.state;
    if (parent === child || !this.hasActive(parent) || !state.tasks.has(child) || AgentTaskRegistry.reaches(state, child, parent)) {
      throw new TaskRegistryError('SubtaskInvalid');
    }
    const children = state.children.get(parent) ?? new Set();
    children.add(child);
    state.children.set(parent, children);
    if (state.tasks.get(parent)!.cancellationRequested()) {
      AgentTaskRegistry.cancelDescendants(state, parent);
    }
  }
  start(conversation: ConversationId, operation: TaskOperation): TaskReceipt {
    return this.startWithCleanup(conversation, null, operation, async (result) => result);
  }
  startChild(parent: SubtaskSpec, child: SubtaskSpec, operation: TaskOperation): TaskReceipt {
    return this.startChildWithCleanup(parent, child, operation, async (result) => result);
  }
  startChildWithCleanup(parent: SubtaskSpec, child: SubtaskSpec, operation: TaskOperation, cleanup: TaskCleanup): TaskReceipt {
    try {
      validateChild(parent, child);
    } catch {
      throw new TaskRegistryError('SubtaskInvalid');
    }
    const parentId = child.parent_conversation_id;
    const childId = child.child_conversation_id;
    const parentEntry = this.state.tasks.get(parentId);
    if (parentEntry === undefined || parentEntry.finished) {
      throw new TaskRegistryError('SubtaskInvalid');
    }
    const parentRun = parentEntry.runId;
    const receipt = this.startWithCleanup(childId, null, operation, cleanup);
    const current = this.state.tasks.get(parentId);
    const stopped = current === undefined || current.runId !== parentRun || current.finished || current.cancellationRequested();
    if (!stopped) {
      const children = this.state.children.get(parentId) ?? new Set();
      children.add(childId);
      this.state.children.set(parentId, children);
    } else {
      void receipt.entry.requestCancellation();
      AgentTaskRegistry.cancelDescendants(this.state, childId);
    }
    return receipt;
  }
  startWithCleanup(conversation: ConversationId, turn: string | null, operation: TaskOperation, cleanup: TaskCleanup): TaskReceipt {
    return this.startWithCleanupClaim(conversation, turn, { value: false }, operation, cleanup);
  }
  startWithCleanupClaim(conversation: ConversationId, turn: string | null, claim: TurnClaim, operation: TaskOperation, cleanup: TaskCleanup): TaskReceipt {
    return this.startWithCleanupClaimId(conversation, turn, claim, randomUUID(), operation, async (result) => ({ completion: await cleanup(result), diagnostic: null }));
  }
  startWithCleanupClaimId(conversation: ConversationId, turn: string | null, claim: TurnClaim, run: string, operation: TaskOperation, cleanup: (result: TaskCompletion) => Promise<TaskObservation>): TaskReceipt {
    const runtime = this.runtime;
    if (runtime === null)
      throw new TaskRegistryError('Unavailable');
    const state = this.state;
    if (state.closing)
      throw new TaskRegistryError('Closing');
    AgentTaskRegistry.retainFinished(state);
    AgentTaskRegistry.pruneLineage(state);
    if (state.tasks.has(conversation) || state.reservations.has(conversation)) {
      throw new TaskRegistryError('Active');
    }
    if (state.tasks.size + Math.max(0, state.reservations.size - state.batchReservations.size) >= MAX_TASKS) {
      throw new TaskRegistryError('Capacity');
    }
    const cancellation = new AgentCancellation(), signal = cancellation.clone();
    // Queue first poll after insertion, preserving Tokio spawn's registry admission boundary.
    const handle = runtime.spawn(async (): Promise<TaskObservation> => {
      let completion: TaskCompletion = 'Completed';
      let diagnostic: ToolOutcomeDiagnostic | null = null;
      try {
        await runtime.spawn(() => operation(signal));
      } catch (cause) {
        if (!(cause instanceof RunError)) {
          completion = 'RecoveryRequired';
        } else if (cause.code === 'Model' && cause.modelError?.code === 'Canceled') {
          completion = 'Canceled';
        } else if (cause.code === 'EventSinkDiagnostic' || cause.code === 'ToolOutcomeUnknownDiagnostic') {
          completion = 'RecoveryRequired';
          diagnostic = cause.diagnostic ?? null;
        } else if (cause.code === 'Model' && cause.modelError?.code === 'PersistenceDiagnostic') {
          completion = 'RecoveryRequired';
          const converted = RunError.fromModel(cause.modelError);
          diagnostic = converted.code === 'EventSinkDiagnostic' ? converted.diagnostic ?? null : null;
        } else if (cause.isEventSink() || cause.code === 'ToolOutcomeUnknown') {
          completion = 'RecoveryRequired';
        } else {
          completion = 'Failed';
        }
      }
      let cleaned: TaskObservation;
      try {
        cleaned = await runtime.spawn(() => cleanup(completion));
      } catch {
        cleaned = { completion: 'RecoveryRequired', diagnostic: null };
      }
      return { completion: cleaned.completion, diagnostic: diagnostic ?? cleaned.diagnostic };
    });
    const entry = new TaskEntry(run, turn, claim, cancellation, handle);
    state.tasks.set(conversation, entry);
    return new TaskReceipt(entry);
  }
  cancel(conversation: ConversationId, run: string): boolean {
    const task = this.state.tasks.get(conversation);
    if (task === undefined || task.runId !== run || task.finished)
      return false;
    void task.requestCancellation();
    AgentTaskRegistry.cancelDescendants(this.state, conversation);
    return true;
  }
  cancelTurn(conversation: ConversationId, turn: string): boolean {
    const task = this.state.tasks.get(conversation);
    if (task === undefined || task.turnId !== turn || task.finished)
      return false;
    void task.requestCancellation();
    AgentTaskRegistry.cancelDescendants(this.state, conversation);
    return true;
  }
  async shutdown(): Promise<[ConversationId, TaskCompletion][]> {
    const state = this.state;
    state.closing = true;
    const tasks = [...state.tasks];
    for (const [, task] of tasks)
      void task.requestCancellation();
    const results: [ConversationId, TaskCompletion][] = [];
    for (const [id, task] of tasks) {
      results.push([id, (await task.wait()).completion]);
    }
    await this.waitForReservations();
    return results;
  }
  isClosing(): boolean {
    return this.state.closing;
  }
  reserveIdle = reserveIdle;
  reserveIdleForBatch = reserveIdleForBatch;
  waitForReservations = waitForReservations;
  [Symbol.dispose](): void {
    for (const task of this.state.tasks.values())
      void task.requestCancellation();
  }
}
