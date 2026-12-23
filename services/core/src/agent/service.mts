export const MAX_OPEN_SESSIONS = 128;
// Original core/agent/service.rs, Workbench c54f796. UI lifetimes never own sessions.
import { randomUUID } from 'node:crypto';
import { HistoryQuery, StoreError, type ConversationId, type ConversationStore, type HistoryPage, type WriterLease } from '@research-assistant/agent-core/conversation';
import { AgentEvent, ConversationProjection, ProjectionError, type EventPayload } from '@research-assistant/agent-core/protocol';
import { DurableConversation, SessionError, type CommittedBatch } from '@research-assistant/agent-core/session';
import type { Database } from '../data-interface/database.mts';
import type { AppStore } from '../storage/index.mts';
import { SqliteConversationStore } from './repository/sqlite-store.mts';
import { SqliteConversationCatalog } from './repository/catalog.mts';
import { SqliteContextCheckpointStore } from './repository/context-window-store.mts';
import * as inputQueue from './repository/input-queue.mts';
import * as proposalApplications from './repository/proposal-applications.mts';
import * as proposalUndos from './repository/proposal-undos.mts';
import { reconcileLegacyRunsOnStartup } from '../ai/index.mts';
import { AgentTaskRegistry } from './tasks.mts';
import { ProcessRegistry } from './process.mts';
import type { McpRuntime } from './mcp-runtime.mts';
import { SessionSlot, NoticeChannel, type SessionOwner, type SlotHandle } from './service-slot.mts';
import { AcceptedHistory } from './service/accepted-history.mts';
import { SnapshotCache } from './service/history-snapshot.mts';
import * as snapshot from './service/history-snapshot.mts';
import * as notices from './service/notifications.mts';
import * as payloads from './service/payloads.mts';
import * as updates from './service/updates.mts';
import * as usage from './service/context-usage.mts';
import * as window from './service/context-window.mts';
import * as budget from './service/token-budget.mts';
import * as hooks from './service/compaction-hooks.mts';
import * as legacy from './service/legacy-recovery.mts';
import * as imports from './service/legacy-import.mts';
import * as rollback from './service/rollback.mts';
import * as run from './service/run.mts';
import * as submission from './service/submission.mts';
import * as deletion from './service/deletion.mts';
import * as discard from './service/workspace-discard.mts';
import { shutdown } from './service/shutdown.mts';

export type { ConversationRollbackRequest } from './service/rollback.mts';
export { SessionTurnInput } from './service/steering.mts';
export type { AcceptedHistoryUpdate } from './service/accepted-history.mts';
export type { OwnedTurn } from './service/run.mts';
export { SubmissionRunError, type SubmissionAdmission } from './service/submission.mts';
export * as historySnapshot from './service/history-snapshot.mts';
const MESSAGES = {
  Unavailable: 'agent session registry unavailable',
  Capacity: 'too many open agent sessions',
  NotOpen: 'agent session is not open',
  Active: 'agent session is still active',
  RollbackConflict: 'conversation rollback history conflict',
} as const;

export class AgentServiceError extends Error {
  constructor(readonly kind: 'Session' | 'Storage' | 'LegacyMigrationIncomplete' | keyof typeof MESSAGES, readonly original?: unknown) {
    super(kind === 'LegacyMigrationIncomplete' ? `legacy reading history import is incomplete: ${String(original)}` : kind === 'Session' || kind === 'Storage' ? original instanceof Error ? original.message : kind : MESSAGES[kind]);
    this.name = 'AgentServiceError';
  }
}

export interface CommitNotice {
  conversation_id: ConversationId;
  watermark: bigint;
}

export function freshLease(id: ConversationId): WriterLease {
  return { conversation_id: id, writer_id: randomUUID() };
}

export function nowMs(): bigint {
  const now = Date.now();
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new AgentServiceError('Unavailable');
  }
  return BigInt(now);
}

export class AgentSessionService {
  readonly sessions = new Map<ConversationId, SessionSlot>();
  readonly batchFenceSlots = new Set<ConversationId>();
  readonly deleting = new Set<ConversationId>();
  readonly notices = new NoticeChannel<CommitNotice>(128);
  readonly acceptedHistory = new AcceptedHistory();
  readonly historySnapshots = new SnapshotCache();
  activityChanged: (() => void) | null = null;
  subtasksChanged: (() => void) | null = null;
  readonly taskRegistry = new AgentTaskRegistry();
  readonly processRegistry = new ProcessRegistry();
  private installedMcpRuntime: McpRuntime | null = null;
  private tmpDirectory: string | null = null;
  updateWaiters = 0;
  constructor(readonly store: ConversationStore<AgentEvent>, readonly compactionDb: Database | null = null) { }
  agentTmpDirectory(): string | null {
    return this.tmpDirectory;
  }
  setAgentTmpDirectory(dir: string | null): void {
    this.tmpDirectory = dir;
  }
  static new(store: ConversationStore<AgentEvent>): AgentSessionService {
    return new AgentSessionService(store);
  }
  static newWithCompactionDb(store: ConversationStore<AgentEvent>, db: Database | null): AgentSessionService {
    return new AgentSessionService(store, db);
  }
  static async fromAppStore(store: AppStore): Promise<AgentSessionService> {
    const guard = await store.connection();
    try {
      try {
        await inputQueue.pauseOnStartup(guard.raw);
        await proposalApplications.recoverOnStartup(guard.raw);
        await proposalUndos.recoverOnStartup(guard.raw);
      } catch (cause) {
        if (cause instanceof StoreError)
          throw cause;
        throw new StoreError('Unavailable');
      }
    } finally {
      await guard.close();
    }
    const database = store.sharedAgentConnection();
    const service = new AgentSessionService(new SqliteConversationStore(database, '新对话'), database);
    service.setAgentTmpDirectory(store.agentTmpDirectory());
    const catalog = SqliteConversationCatalog.fromAppStore(store);
    void Promise.resolve().then(() => catalog.collectDeletedWorkspaces()).catch(cause => console.error(`agent deleted-workspace cleanup deferred: ${String(cause)}`));
    service.installAppNotifications(store);
    return service;
  }
  hasLoggedData(): boolean {
    return this.compactionDb?.logged() ?? false;
  }
  ownsData(database: Database): boolean {
    return this.compactionDb === database;
  }
  activeContextCheckpoint(conversation: string) {
    return this.compactionDb === null ? Promise.resolve(null) : new SqliteContextCheckpointStore(this.compactionDb).readActive(conversation);
  }
  processes(): ProcessRegistry {
    return this.processRegistry;
  }
  tasks(): AgentTaskRegistry {
    return this.taskRegistry;
  }
  taskSettlementDatabase(): Database | null {
    return this.compactionDb?.logged() ? this.compactionDb : null;
  }
  async installMcpRuntime(runtime: McpRuntime): Promise<void> {
    const retained = runtime.retain(), old = this.installedMcpRuntime;
    this.installedMcpRuntime = retained;
    await old?.[Symbol.asyncDispose]();
  }
  async clearMcpRuntime(): Promise<void> {
    const old = this.installedMcpRuntime;
    this.installedMcpRuntime = null;
    await old?.[Symbol.asyncDispose]();
  }
  async mcpRuntime(): Promise<McpRuntime | null> {
    return this.installedMcpRuntime?.retain() ?? null;
  }
  subscribe() {
    return this.notices.subscribe();
  }
  slot(id: ConversationId, create: boolean): SlotHandle {
    const found = this.sessions.get(id);
    if (found)
      return found.retain();
    if (!create)
      throw new AgentServiceError('NotOpen');
    for (const [known, slot] of this.sessions) {
      if (slot.references !== 1)
        continue;
      const guard = slot.tryLock();
      if (guard === null)
        continue;
      try {
        if (guard.owner.value === null) {
          this.sessions.delete(known);
          slot.references--;
        }
      } finally {
        guard.release();
      }
    }
    if ([...this.sessions.keys()].filter(id => !this.batchFenceSlots.has(id)).length >= MAX_OPEN_SESSIONS) {
      throw new AgentServiceError('Capacity');
    }
    const slot = new SessionSlot();
    this.sessions.set(id, slot);
    return slot.retain();
  }
  clearOwner(owner: SessionOwner): void {
    const previous = owner.value;
    owner.value = null;
    previous?.[Symbol.dispose]();
  }
  async create(id: ConversationId): Promise<ConversationProjection> {
    using slot = this.slot(id, true);
    const guard = await slot.lock();
    try {
      if (guard.owner.value !== null)
        throw new StoreError('AlreadyExists');
      const session = await DurableConversation.create(this.store, freshLease(id));
      const projection = session.projection().clone();
      guard.owner.value = session;
      return projection;
    } finally {
      guard.release();
    }
  }
  async open(id: ConversationId): Promise<ConversationProjection> {
    using slot = this.slot(id, true);
    const guard = this.deleting.has(id) ? await slot.lock() : slot.tryLock();
    if (guard === null)
      return this.readProjection(id);
    try {
      const existing = guard.owner.value;
      if (existing !== null) {
        if (existing.needsRecovery()) {
          throw new AgentServiceError('Session', new SessionError('RecoveryRequired'));
        }
        return existing.projection().clone();
      }
      const session = await DurableConversation.resume(this.store, freshLease(id));
      try {
        await this.checkLegacyRecovery(id, session);
        const receipt = await session.interruptRecoveredTurn(randomUUID(), nowMs());
        if (receipt !== null)
          this.notify(id, receipt);
        const projection = session.projection().clone();
        guard.owner.value = session;
        return projection;
      } catch (cause) {
        session[Symbol.dispose]();
        throw cause;
      }
    } finally {
      guard.release();
    }
  }
  async readProjection(id: ConversationId): Promise<ConversationProjection> {
    const projection = new ConversationProjection(id);
    let after = 0n;
    let snapshotCount: bigint | null = null;
    for (;;) {
      const remaining = snapshotCount === null ? 500n : snapshotCount > after ? snapshotCount - after : 0n;
      if (remaining === 0n)
        break;
      const page = await this.store.history(HistoryQuery.new(id, after, Number(remaining < 500n ? remaining : 500n)));
      snapshotCount ??= page.durable_count;
      const count = snapshotCount;
      if (page.durable_count < count)
        throw new StoreError('CorruptHistory');
      const previous = projection.seq();
      for (const event of page.items) {
        try {
          projection.apply(event);
        } catch (cause) {
          if (cause instanceof ProjectionError)
            throw new SessionError('Projection', cause);
          throw cause;
        }
      }
      if (projection.seq() > count || projection.seq() === previous && projection.seq() < count) {
        throw new StoreError('CorruptHistory');
      }
      after = projection.seq();
      if (after === count)
        break;
      if (page.next_offset !== after)
        throw new StoreError('CorruptHistory');
    }
    if (projection.seq() !== (snapshotCount ?? 0n)) {
      throw new StoreError('CorruptHistory');
    }
    return projection;
  }
  async createOrOpen(id: ConversationId): Promise<ConversationProjection> {
    try {
      return await this.create(id);
    } catch (cause) {
      if (cause instanceof StoreError && cause.code === 'AlreadyExists' || cause instanceof SessionError && cause.original instanceof StoreError && cause.original.code === 'AlreadyExists') {
        return this.open(id);
      }
      throw cause;
    }
  }
  async commit(id: ConversationId, events: readonly AgentEvent[], signal?: AbortSignal): Promise<CommittedBatch> {
    using slot = this.slot(id, false);
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (!session)
        throw new AgentServiceError('NotOpen');
      const receipt = await session.commit(events, signal);
      this.notify(id, receipt);
      return receipt;
    } finally {
      guard.release();
    }
  }
  async commitPayload(id: ConversationId, requestId: string, payload: EventPayload, signal?: AbortSignal): Promise<void> {
    await this.commitPayloads(id, requestId, [payload], signal);
  }
  async commitPayloads(id: ConversationId, requestId: string, values: readonly EventPayload[], signal?: AbortSignal): Promise<CommittedBatch> {
    if (values.length === 0 || values.length > 500) {
      throw new AgentServiceError('Session', new SessionError('InvalidBatch'));
    }
    using slot = this.slot(id, false);
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (!session)
        throw new AgentServiceError('NotOpen');
      return await this.commitPayloadsOwned(id, requestId, values, session, signal);
    } finally {
      guard.release();
    }
  }
  async recover(id: ConversationId): Promise<ConversationProjection> {
    using slot = this.slot(id, false);
    const guard = await slot.lock();
    try {
      if (guard.owner.value !== null && !guard.owner.value.needsRecovery()) {
        throw new AgentServiceError('Active');
      }
      this.clearOwner(guard.owner);
      const session = await DurableConversation.resume(this.store, freshLease(id));
      try {
        await this.checkLegacyRecovery(id, session);
        const receipt = await session.interruptRecoveredTurn(randomUUID(), nowMs());
        if (receipt)
          this.notify(id, receipt);
        const projection = session.projection().clone();
        guard.owner.value = session;
        return projection;
      } catch (cause) {
        session[Symbol.dispose]();
        throw cause;
      }
    } finally {
      guard.release();
    }
  }
  readSince(id: ConversationId, after: bigint, limit: number, signal?: AbortSignal): Promise<HistoryPage<AgentEvent>> {
    return this.store.history(HistoryQuery.new(id, after, limit), signal);
  }
  async releaseIdle(id: ConversationId): Promise<void> {
    using slot = this.slot(id, false);
    const guard = await slot.lock();
    try {
      const session = guard.owner.value;
      if (session && (session.needsRecovery() || session.projection().activeTurn() !== null) || slot.slot.references !== 2) {
        throw new AgentServiceError('Active');
      }
      this.clearOwner(guard.owner);
      this.sessions.delete(id);
      slot.slot.references--;
    } finally {
      guard.release();
    }
  }
  notify(id: ConversationId, receipt: CommittedBatch): void {
    this.acceptedHistory.push(id, receipt);
    this.notices.send({ conversation_id: id, watermark: receipt.watermark });
    this.notifyLifecycle(receipt);
  }
  observeHistorySnapshot(id: ConversationId, watermark: bigint): void {
    this.acceptedHistory.observeSnapshot(id, watermark);
  }
  invalidateAcceptedHistory(id: ConversationId): void {
    this.acceptedHistory.invalidate(id);
  }
  invalidateAllAcceptedHistory(): void {
    this.acceptedHistory.clear();
  }
  commitPayloadsOwned = payloads.commitPayloadsOwned;
  installAppNotifications = notices.installAppNotifications;
  notifyLifecycle = notices.notifyLifecycle;
  notifyDeleted = notices.notifyDeleted;
  waitAcceptedInner = updates.waitAcceptedInner;
  waitForAcceptedHistory = updates.waitForAcceptedHistory;
  waitForHistory = updates.waitForHistory;
  readFrozenHistory = snapshot.readFrozenHistory;
  invalidateHistorySnapshots = snapshot.invalidateHistorySnapshots;
  recordContextUsage = usage.recordContextUsage;
  contextUsage = usage.contextUsage;
  newContextRequest = window.newContextRequest;
  takeCompactSessionStart = window.takeCompactSessionStart;
  installContextCheckpoint = window.installContextCheckpoint;
  initialWindowMetadata = budget.initialWindowMetadata;
  threadHint = budget.threadHint;
  contextFragments = budget.contextFragments;
  tokenBudgetDecision = budget.tokenBudgetDecision;
  prepareTokenBudgetWindow = budget.prepareTokenBudgetWindow;
  restoreTokenBudgetWindowOwned = budget.restoreTokenBudgetWindowOwned;
  compactHookContexts = hooks.compactHookContexts;
  recordCompactionHookResult = hooks.recordCompactionHookResult;
  recordCompactionHook = hooks.recordCompactionHook;
  checkLegacyRecovery = legacy.checkLegacyRecovery;
  ensureNoLegacyImport = legacy.ensureNoLegacyImport;
  commitFreshLegacyImport = imports.commitFreshLegacyImport;
  holdLegacyFinalization = imports.holdLegacyFinalization;
  rollbackConversation = rollback.rollbackConversation;
  startOwnedTurn = run.startOwnedTurn;
  startTurnWithId = run.startTurnWithId;
  reconcileStoppedTurn = run.reconcileStoppedTurn;
  existingSubmission = submission.existingSubmission;
  existingCompaction = submission.existingCompaction;
  existingTurn = submission.existingTurn;
  startSubmission = submission.startSubmission;
  startCompactSubmission = submission.startCompactSubmission;
  startSubmissionTask = submission.startSubmissionTask;
  beginSubmission = submission.beginSubmission;
  deleteConversationsBatch = deletion.deleteConversationsBatch;
  deleteConversation = deletion.deleteConversation;
  deleteConversationInEpoch = deletion.deleteConversationInEpoch;
  deleteConversationOwned = deletion.deleteConversationOwned;
  discardWorkspace = discard.discardWorkspace;
  discardWorkspaceWith = discard.discardWorkspaceWith;
  shutdown = shutdown;
}
