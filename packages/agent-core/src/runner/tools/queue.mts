// Original runner/tools/queue.rs: FIFO shared/exclusive admission retained until receipt.
import type { ModelStreamEvent } from '../../model/types.mts';
import { ModelError } from '../../model/types.mts';
import type { ToolExecutor } from '../contracts.mts';
import { RunError } from '../error.mts';
import type { PreparedTool } from '../tools.mts';
import { asRunError, failurePriority } from '../tools.mts';
import * as feedback from '../tool-feedback.mts';

type GatePermit = 'none' | 'shared' | 'exclusive';
type ToolResult = {
  readonly ok: true;
  readonly value: feedback.Execution;
} | {
  readonly ok: false;
  readonly error: RunError;
};

export interface CompletedTool {
  readonly prepared: PreparedTool;
  readonly result: ToolResult;
  readonly permit: GatePermit;
}
export type QueueStep = {
  readonly kind: 'event';
  readonly event: ModelStreamEvent | null;
} | {
  readonly kind: 'tool';
  readonly completed: CompletedTool;
};
/** A single pending next() survives tool wakeups and durable commits. */
export class PendingModelRead {
  settled = false;
  result: {
    ok: true;
    value: ModelStreamEvent | null;
  } | {
    ok: false;
    error: unknown;
  } | null = null;
  private pending: Promise<void> | undefined;
  constructor(private readonly read: Promise<ModelStreamEvent | null> | (() => Promise<ModelStreamEvent | null>)) {
    // An already-started read must acquire its rejection owner immediately.
    if (typeof read !== 'function')
      this.pending = this.observe(read);
  }
  private observe(read: Promise<ModelStreamEvent | null>): Promise<void> {
    return read.then(value => {
      this.result = { ok: true, value };
      this.settled = true;
    }, error => {
      this.result = { ok: false, error };
      this.settled = true;
    });
  }
  get ready(): Promise<void> {
    return this.pending ??= this.observe(Promise.resolve().then(() => typeof this.read === 'function' ? this.read() : this.read));
  }
}

export class ToolQueue {
  readonly #waiting: {
    index: number;
    prepared: PreparedTool;
  }[] = [];
  readonly #active = new Map<number, Promise<void>>();
  readonly #results: (CompletedTool | null)[] = [];
  #exclusive = false;
  #readers = 0;
  #nextResult = 0;
  #awaitingReceipt: GatePermit | null = null;
  #dispatchStopped = false;
  readonly #wakeups = new Set<() => void>();
  constructor(readonly tools: ToolExecutor) { }
  admit(prepared: PreparedTool): void {
    const index = this.#results.length;
    this.#results.push(null);
    this.#waiting.push({ index, prepared });
  }
  stopWaiting(): void {
    this.#dispatchStopped = true;
    this.#waiting.length = 0;
    this.#wake();
  }
  abortWaiting(): void {
    this.#dispatchStopped = true;
    for (const { index, prepared } of this.#waiting.splice(0)) {
      this.#results[index] = {
        prepared,
        permit: 'none',
        result: {
          ok: true,
          value: {
            output: prepared.feedback === null ? feedback.stoppedBeforeStart() : { ...prepared.feedback },
            receipt_required: false,
            canceled: false,
          },
        },
      };
    }
    this.#wake();
  }
  #wake(): void {
    for (const wake of this.#wakeups)
      wake();
    this.#wakeups.clear();
  }
  #stopped(): boolean {
    return this.#results.some(value => value !== null && (value.prepared.failure !== null || !value.result.ok || value.result.value.canceled));
  }
  async #dispatch(): Promise<void> {
    if (this.#dispatchStopped)
      return;
    for (;;) {
      const next = this.#waiting[0];
      if (next === undefined || this.#exclusive || !next.prepared.parallel && this.#readers !== 0) {
        break;
      }
      // Before granting another eligible effect, let ready owner continuations
      // settle without guessing their await depth. A blocked writer or an empty
      // queue must not delay ready model facts behind unrelated running work.
      if (this.#active.size !== 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (this.#stopped()) {
          this.#dispatchStopped = true;
          return;
        }
      }
      this.#waiting.shift();
      const { index, prepared } = next;
      this.#exclusive = !prepared.parallel;
      if (prepared.parallel)
        this.#readers++;
      const permit: GatePermit = prepared.parallel ? 'shared' : 'exclusive';
      const owned = Promise.resolve().then(async (): Promise<ToolResult> => {
        if (prepared.feedback !== null) {
          return {
            ok: true,
            value: {
              output: { ...prepared.feedback },
              receipt_required: false,
              canceled: false,
            },
          };
        }
        if (this.#dispatchStopped) {
          return {
            ok: true,
            value: {
              output: feedback.stoppedBeforeStart(),
              receipt_required: false,
              canceled: false,
            },
          };
        }
        if (prepared.call === null)
          throw new Error('validated call');
        try {
          return {
            ok: true,
            value: await feedback.execute(this.tools, structuredClone(prepared.call)),
          };
        } catch (cause) {
          return { ok: false, error: asRunError(cause) };
        }
      }).then(result => {
        this.#results[index] = {
          prepared,
          result,
          permit,
        };
        this.#active.delete(index);
        if (this.#stopped())
          this.#dispatchStopped = true;
        this.#wake();
      });
      this.#active.set(index, owned);
    }
  }
  async poll(): Promise<void> {
    // Let owners already resolved in this JS turn install their result before
    // granting another effect, corresponding to the original poll-before-dispatch.
    await Promise.resolve();
    if (this.#stopped()) {
      this.#dispatchStopped = true;
      return;
    }
    await this.#dispatch();
    if (this.#stopped())
      this.#dispatchStopped = true;
  }
  #take(): CompletedTool | null {
    const value = this.#results[this.#nextResult];
    if (value == null)
      return null;
    this.#results[this.#nextResult] = null;
    this.#nextResult++;
    this.#awaitingReceipt = value.permit;
    return value;
  }
  async #wait(read?: PendingModelRead): Promise<void> {
    let wake: () => void = () => { };
    const changed = new Promise<void>(resolve => {
      wake = resolve;
      this.#wakeups.add(wake);
    });
    try {
      if (read === undefined) {
        await changed;
      } else {
        await Promise.race([changed, read.ready]);
      }
    } finally {
      this.#wakeups.delete(wake);
    }
  }
  async next(read: PendingModelRead): Promise<QueueStep> {
    for (;;) {
      await this.poll();
      let failure: RunError | null = null;
      for (const completed of this.#results) {
        if (completed === null)
          continue;
        const error = completed.result.ok ? completed.prepared.failure : completed.result.error;
        if (error !== null && (failure === null || failurePriority(error) > failurePriority(failure))) {
          failure = error;
        }
      }
      if (failure !== null)
        throw failure;
      if (this.#results.some(completed => completed?.result.ok && completed.result.value.canceled)) {
        throw RunError.fromModel(new ModelError('Canceled'));
      }
      const completed = this.#take();
      if (completed !== null)
        return { kind: 'tool', completed };
      if (read.settled) {
        if (read.result === null)
          throw new Error('settled model read');
        if (!read.result.ok)
          throw asRunError(read.result.error);
        return { kind: 'event', event: read.result.value };
      }
      await this.#wait(read);
      // A read can itself wake a tool owner. Deliver that already-returned
      // model fact before polling the owner again; the next poll still gates
      // execution of its newly durable intent.
      if (read.settled) {
        if (read.result === null)
          throw new Error('settled model read');
        if (!read.result.ok)
          throw asRunError(read.result.error);
        const ready = this.#results[this.#nextResult];
        if (ready?.result.ok && ready.prepared.failure === null && !ready.result.value.canceled) {
          const completed = this.#take();
          if (completed !== null)
            return { kind: 'tool', completed };
        }
        return { kind: 'event', event: read.result.value };
      }
    }
  }
  async nextResult(): Promise<CompletedTool | null> {
    if (this.#awaitingReceipt !== null) {
      throw new Error('release the preceding result gate');
    }
    for (;;) {
      await this.poll();
      const result = this.#take();
      if (result !== null)
        return result;
      if (this.#waiting.length === 0 && this.#active.size === 0)
        return null;
      await this.#wait();
    }
  }
  releaseResult(): void {
    const permit = this.#awaitingReceipt;
    if (permit === null)
      throw new Error('one issued tool result');
    this.#awaitingReceipt = null;
    if (permit === 'shared') {
      this.#readers--;
    } else if (permit === 'exclusive')
      this.#exclusive = false;
  }
}
