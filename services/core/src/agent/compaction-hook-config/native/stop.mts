// Original native/stop.rs, c54f796. Task-owned dispatch; admission and finish transactions survive cancellation.
import { v4 as newUuid } from '../../../runtime/uuid.mts';
import { ModelError } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { StopEvent, StopHandlerOutput } from '@research-assistant/agent-core/runner';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { AsyncMutex } from '../../../storage/synchronization.mts';
import { ConfiguredHookStage, matchesHookMatcher, type ConfiguredHook } from '../../compaction-hook-config.mts';
import { HookCommandError } from '../../compaction-hook-process.mts';
import { ProcessStopHook, type StopTarget, type StopRequest, type StopCommandSource, type StopHookLauncher } from '../../stop-hook-process.mts';
import type { ProcessSpec } from '../../process.mts';
import type { AgentHost } from '../../model.mts';
import { GrantKey } from '../../repository/compaction-hook-trust.mts';
import type { LiveHookGrant } from '../consent.mts';
import type { NativeHookFactory } from '../native.mts';
import type { HookWorkspaceSource } from './workspace.mts';
import { SqliteStopHookAudit, type Admission, type Outcome } from '../../repository/stop-hook-audit.mts';
import { StopHandlerCollector, StopCollectedOutcome } from './stop/collector.mts';
import { resolution, type StopResolution } from './stop/prompt.mts';

export { StopHandlerCollector, StopCollectedOutcome };
export { StopResolution, type StopPromptPart } from './stop/prompt.mts';
export { NativeStopRuntime } from './stop/runtime.mts';

export interface StopHandlerResult {
  readonly handler_id: string;
  readonly run_id: string;
  readonly output: StopHandlerOutput;
}
export type StopHandlerNotification = {
  readonly kind: 'Started' | 'Canceled';
} | {
  readonly kind: 'Completed';
  readonly output: StopHandlerOutput;
};

export interface StopHandlerObserver {
  notify(handlerId: string, runId: string, notification: StopHandlerNotification): void;
}

export class StopRecordedError extends Error {
  constructor(readonly kind: 'Storage' | 'Dispatch' | 'Clock', readonly invocation_id: string | null, readonly original?: unknown) {
    super(kind === 'Storage' ? `stop hook persistence failed (invocation ${invocation_id})` : kind === 'Dispatch' ? `stop hook dispatch failed (invocation ${invocation_id})` : `stop hook clock unavailable (invocation ${invocation_id})`, original === undefined ? undefined : { cause: original });
  }
}

export class RecordedStopRun {
  constructor(readonly invocation_id: string, readonly canceled: boolean, readonly outcomes: readonly (readonly [string, string, Outcome])[]) { }
  resolution(): StopResolution {
    return resolution(this.canceled, this.outcomes);
  }
}

export function timestamp(invocationId: string): bigint {
  const value = Date.now();
  if (!Number.isSafeInteger(value) || value < 0 || BigInt(value) > 0x7fffffffffffffffn) {
    throw new StopRecordedError('Clock', invocationId);
  }
  return BigInt(value);
}

export function matchesTarget(stage: ConfiguredHookStage, target: StopTarget): boolean {
  return stage.kind === 'stop' && target.kind === 'stop' || stage.kind === 'subagentStop' && target.kind === 'subagentStop';
}

export function matchesHandler(handler: ConfiguredHook, target: StopTarget): boolean {
  return matchesTarget(handler.stage, target) && (target.kind === 'stop' || matchesHookMatcher(handler.matcher, target.agent_type));
}

export function matchesEvent(stage: ConfiguredHookStage, event: StopEvent): boolean {
  return stage.kind === 'stop' && event === 'stop' || stage.kind === 'subagentStop' && event === 'subagentStop';
}
export const targetEvent = (target: StopTarget): StopEvent => target.kind === 'stop' ? 'stop' : 'subagentStop';

export async function prepareStopInner(factory: NativeHookFactory, host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceSource | null, event: StopEvent, target: StopTarget | null): Promise<NativeStopHandlers | null> {
  const retained: LiveHookGrant[] = [];
  let transferred = false;
  try {
    const snapshot = await factory.settings.snapshot();
    if (snapshot === null || !snapshot.configuration.handlers().some(handler => handler.enabled && matchesEvent(handler.stage, event) && (target === null || matchesHandler(handler, target)))) {
      return null;
    }
    if (workspace === null)
      throw new ModelError('Unavailable');
    const { path, device, inode, configuration } = snapshot;
    const revision = configuration.revision();
    const writer = new AsyncMutex(undefined);
    const handlers: DeferredStop[] = [];
    for (const handler of configuration.handlers().filter(handler => handler.enabled && matchesEvent(handler.stage, event) && (target === null || matchesHandler(handler, target)))) {
      const key = GrantKey.new(path, handler.id, host, record.input.model);
      const grant = await factory.settings.consent().load(key);
      retained.push(grant);
      const authority = new StopAuthority(handler.id, handler.stage, revision, path, device, inode, key, grant, structuredClone(record));
      if (!authority.allowed())
        throw new ModelError('Unavailable');
      handlers.push(new DeferredStop(handler, authority, workspace, writer));
    }
    const prepared = new NativeStopHandlers(handlers, event, target);
    transferred = true;
    return prepared;
  } catch {
    throw new ModelError('Unavailable');
  } finally {
    if (!transferred)
      for (const grant of retained)
        grant[Symbol.dispose]();
  }
}

export class NativeStopHandlers implements AsyncDisposable {
  #disposed = false;
  constructor(readonly handlers: readonly DeferredStop[], readonly event: StopEvent, readonly target: StopTarget | null) { }
  handlerIds(target: StopTarget): string[] {
    if (this.target !== null && !ownedValueEqual(this.target, target))
      return [];
    return this.handlers.filter(handler => matchesHandler(handler.handler, target)).map(handler => handler.handler.id);
  }
  async runRecorded(request: StopRequest, audit: SqliteStopHookAudit, cancellation: Promise<void> | AbortSignal): Promise<RecordedStopRun | null> {
    if (this.event !== targetEvent(request.target) || this.target !== null && !ownedValueEqual(this.target, request.target)) {
      throw new StopRecordedError('Dispatch', null);
    }
    const runs = this.handlerIds(request.target).map(handler => [handler, newUuid()] as const);
    if (runs.length === 0)
      return null;
    for (const handler of this.handlers.filter(handler => matchesHandler(handler.handler, request.target))) {
      try {
        if (handler.handler.id !== handler.authority.id)
          throw new HookCommandError();
        handler.authority.check(request);
      } catch {
        throw new StopRecordedError('Dispatch', null);
      }
    }
    const admission: Admission = {
      invocation_id: newUuid(),
      conversation_id: request.conversation_id,
      turn_id: request.turn_id,
      event: targetEvent(request.target),
      model: structuredClone(request.model),
      handlers: runs,
    };
    const collector = StopHandlerCollector.new(runs);
    if (collector === null) {
      throw new StopRecordedError('Dispatch', admission.invocation_id);
    }
    try {
      await audit.admit(admission, timestamp(admission.invocation_id));
    } catch (source) {
      if (source instanceof StopRecordedError)
        throw source;
      throw new StopRecordedError('Storage', admission.invocation_id, source);
    }
    const controller = new AbortController();
    let canceled = false, cancelRequested = false;
    const abort = () => {
      cancelRequested = true;
      controller.abort();
    };
    let remove = () => { };
    let canceledFuture: Promise<void>;
    if (cancellation instanceof AbortSignal) {
      if (cancellation.aborted)
        abort();
      canceledFuture = new Promise(resolve => {
        const listener = () => {
          abort();
          resolve();
        };
        cancellation.addEventListener('abort', listener, { once: true });
        remove = () => cancellation.removeEventListener('abort', listener);
        if (cancellation.aborted)
          resolve();
      });
    } else {
      canceledFuture = cancellation.then(() => {
        abort();
      });
    }
    try {
      await Promise.resolve();
      if (cancelRequested) {
        canceled = true;
      } else {
        const run = this.runWithObserver(request, runs, collector, controller.signal);
        const selected = await Promise.race([
          canceledFuture.then(() => ({ kind: 'canceled' } as const)),
          run.then(() => ({ kind: 'completed' } as const), error => ({ kind: 'failed', error } as const)),
        ]);
        if (selected.kind === 'canceled') {
          canceled = true;
          controller.abort();
          await run.catch(() => { });
        } else if (selected.kind === 'failed') {
          throw new StopRecordedError('Dispatch', admission.invocation_id, selected.error);
        }
      }
    } finally {
      remove();
    }
    const collected = collector.outcomes(canceled);
    if (collected === null) {
      throw new StopRecordedError('Dispatch', admission.invocation_id);
    }
    const outcomes = collected.map(([handler, run, outcome]) => [handler, run, StopCollectedOutcome.into(outcome)] as const);
    try {
      await audit.finish(admission, { canceled, outcomes }, timestamp(admission.invocation_id));
    } catch (source) {
      if (source instanceof StopRecordedError)
        throw source;
      throw new StopRecordedError('Storage', admission.invocation_id, source);
    }
    return new RecordedStopRun(admission.invocation_id, canceled, outcomes);
  }
  run(request: StopRequest, runs: readonly (readonly [string, string])[]) {
    return this.runWithObserver(request, runs, { notify() { } });
  }
  async runWithObserver(request: StopRequest, runs: readonly (readonly [string, string])[], observer: StopHandlerObserver, signal?: AbortSignal): Promise<StopHandlerResult[]> {
    if (this.event !== targetEvent(request.target) || this.target !== null && !ownedValueEqual(this.target, request.target)) {
      throw new ModelError('InvalidRequest');
    }
    const selected = this.handlers.filter(handler => matchesHandler(handler.handler, request.target));
    const ids = new Set<string>();
    if (runs.length !== selected.length || runs.some(([handler, run], index) => {
      if (handler !== selected[index]?.handler.id || isNilUuid(run) || ids.has(run)) {
        return true;
      }
      ids.add(run);
      return false;
    })) {
      throw new ModelError('InvalidRequest');
    }
    const controller = new AbortController(), abort = () => controller.abort();
    if (signal?.aborted)
      abort();
    signal?.addEventListener('abort', abort, { once: true });
    const tasks = selected.map(async (handler, index) => {
      if (controller.signal.aborted)
        throw new ModelError('Canceled');
      const identity = runs[index];
      if (identity === undefined)
        throw new ModelError('InvalidRequest');
      const [handlerId, runId] = identity;
      const guard = Observation.start(observer, handlerId, runId);
      try {
        const output = await handler.execute(request, controller.signal);
        if (controller.signal.aborted)
          throw new ModelError('Canceled');
        guard.complete(output);
        return {
          handler_id: handlerId,
          run_id: runId,
          output,
        };
      } finally {
        guard[Symbol.dispose]();
      }
    });
    try {
      return await Promise.all(tasks);
    } catch (cause) {
      controller.abort();
      await Promise.allSettled(tasks);
      throw cause;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }
  async [Symbol.asyncDispose]() {
    if (this.#disposed)
      return;
    this.#disposed = true;
    for (const handler of this.handlers)
      handler.authority.grant[Symbol.dispose]();
  }
}

export class Observation implements Disposable {
  completed = false;
  private constructor(readonly observer: StopHandlerObserver, readonly handler_id: string, readonly run_id: string) { }
  static start(observer: StopHandlerObserver, handlerId: string, runId: string) {
    observer.notify(handlerId, runId, { kind: 'Started' });
    return new Observation(observer, handlerId, runId);
  }
  complete(output: StopHandlerOutput) {
    this.observer.notify(this.handler_id, this.run_id, { kind: 'Completed', output });
    this.completed = true;
  }
  [Symbol.dispose]() {
    if (!this.completed) {
      this.observer.notify(this.handler_id, this.run_id, { kind: 'Canceled' });
    }
  }
}

export class StopAuthority {
  constructor(readonly id: string, readonly stage: ConfiguredHookStage, readonly revision: string, readonly path: string, readonly device: bigint, readonly inode: bigint, readonly key: GrantKey, readonly grant: LiveHookGrant, readonly record: SubmissionRecord) { }
  allowed() {
    return this.grant.allows(this.key, {
      canonicalPath: this.path,
      device: this.device,
      inode: this.inode,
    }, this.revision);
  }
  check(request: StopRequest) {
    if (!matchesTarget(this.stage, request.target) || !ownedValueEqual(request.model, this.record.input.model) || request.conversation_id !== this.record.conversation_id || request.turn_id !== this.record.turn_id || !this.allowed()) {
      throw new HookCommandError();
    }
  }
}

export class DeferredStop {
  constructor(readonly handler: ConfiguredHook, readonly authority: StopAuthority, readonly workspace: HookWorkspaceSource, readonly writer: AsyncMutex<undefined>) { }
  async execute(request: StopRequest, signal?: AbortSignal): Promise<StopHandlerOutput> {
    const fail = (): StopHandlerOutput => ({
      status: { kind: 'failed', diagnostic: 'stop hook authorization or workspace unavailable' },
      system_message: null,
    });
    return this.writer.run(async () => {
      if (signal?.aborted)
        throw new ModelError('Canceled');
      try {
        if (this.handler.id !== this.authority.id)
          throw new HookCommandError();
        this.authority.check(request);
      } catch {
        return fail();
      }
      let workspace, process;
      try {
        workspace = await this.workspace.prepare(this.authority.record, signal);
        process = this.handler.candidateIn(workspace.directory);
      } catch {
        return fail();
      }
      const launcher = workspace.stopLauncher((_scope, request) => this.authority.check(request));
      const source = new FrozenStop(process, launcher, this.authority);
      let hook;
      try {
        hook = new ProcessStopHook(source, this.handler.timeout, this.handler.output_bytes);
      } catch {
        return fail();
      }
      return hook.run(request, signal);
    });
  }
}

export class FrozenStop implements StopCommandSource {
  constructor(readonly process: ProcessSpec, readonly launcher: StopHookLauncher, readonly authority: StopAuthority) { }
  prepare(request: StopRequest) {
    this.authority.check(request);
    return {
      process: {
        program: this.process.program,
        arguments: [...this.process.arguments],
        directory: this.process.directory,
        environment: new Map(this.process.environment),
      },
      transcript_path: null,
      launcher: this.launcher,
    };
  }
}
