// Original compaction_hook_config/native.rs, c54f796. Preparation freezes config/consent; invocation acquires the original workspace lazily.
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import { ModelError } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { AsyncMutex } from '../../storage/synchronization.mts';
import type { HookConsentService } from '../compaction-hook-commands.mts';
import type { HookContextBudget } from '../compaction-hook-spill.mts';
import { GrantKey } from '../repository/compaction-hook-trust.mts';
import { ProcessCompactionHooks, HookCommandError } from '../compaction-hook-process.mts';
import { HookConfigError, FrozenCommand, matchesHookMatcher, type HookInvocationAuthority, type ConfiguredHook } from '../compaction-hook-config.mts';
import type { AgentHost } from '../model.mts';
import type { LiveHookGrant } from './consent.mts';
import type { HookWorkspaceSource } from './native/workspace.mts';
import * as stop from './native/stop.mts';
import type { StopEvent } from '@research-assistant/agent-core/runner';
import type { StopTarget } from '../stop-hook-process.mts';

export { HookWorkspace, HookWorkspaceSource } from './native/workspace.mts';
export * from './native/stop.mts';
export { NativeStopRuntime } from './native/stop/runtime.mts';

export class NativeHookFactory {
  constructor(readonly settings: HookConsentService) { }
  static new(settings: HookConsentService) {
    return new NativeHookFactory(settings);
  }
  async prepare(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceSource | null, budget: HookContextBudget | null): Promise<hooks.CompactionHooks | null> {
    const retained: Authority[] = [];
    let transferred = false;
    try {
      const snapshot = await this.settings.snapshot();
      if (snapshot === null || !snapshot.configuration.handlers().some(handler => handler.enabled && handler.stage.compaction() !== null)) {
        return null;
      }
      if (workspace === null || budget === null)
        throw new ModelError('Unavailable');
      const { path, device, inode, configuration } = snapshot;
      const revision = configuration.revision();
      const writer = new AsyncMutex(undefined);
      const handlers: hooks.CompactionHookHandler[] = [];
      for (const handler of configuration.handlers().filter(handler => handler.enabled && handler.stage.compaction() !== null)) {
        const stage = handler.stage.compaction();
        if (stage === null)
          throw new ModelError('Unavailable');
        const key = GrantKey.new(path, handler.id, host, record.input.model);
        const grant = await this.settings.consent().load(key);
        const state = new Authority(handler.id, stage, revision, path, device, inode, key, grant, structuredClone(record));
        retained.push(state);
        if (handler.matcher === null && !state.allowed())
          throw new ModelError('Unavailable');
        handlers.push({
          id: handler.id,
          stage,
          hooks: new DeferredHook(handler, state, workspace, writer),
        });
      }
      const concurrent = new hooks.ConcurrentCompactionHooks(handlers, new QuietObserver());
      const prepared = budget.wrap(record.input.model, concurrent, this.settings.outputStore());
      let disposed = false;
      Object.assign(prepared, {
        [Symbol.asyncDispose]: async () => {
          if (disposed)
            return;
          disposed = true;
          for (const authority of retained)
            authority.grant[Symbol.dispose]();
        },
      });
      transferred = true;
      return prepared;
    } catch {
      throw new ModelError('Unavailable');
    } finally {
      if (!transferred) {
        for (const authority of retained)
          authority.grant[Symbol.dispose]();
      }
    }
  }
  prepareStop(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceSource | null, event: StopEvent) {
    return stop.prepareStopInner(this, host, record, workspace, event, null);
  }
  prepareStopTarget(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceSource | null, target: StopTarget) {
    return stop.prepareStopInner(this, host, record, workspace, stop.targetEvent(target), target);
  }
}

export class QuietObserver implements hooks.HookHandlerObserver {
  notify(_id: string, _request: hooks.CompactionHookRequest, _notification: hooks.CompactionHookNotification): void { }
}

export class Authority implements HookInvocationAuthority {
  constructor(readonly id: string, readonly stage: hooks.CompactionHookStage, readonly revision: string, readonly path: string, readonly device: bigint, readonly inode: bigint, readonly key: GrantKey, readonly grant: LiveHookGrant, readonly record: SubmissionRecord) { }
  allowed() {
    return this.grant.allows(this.key, {
      canonicalPath: this.path,
      device: this.device,
      inode: this.inode,
    }, this.revision);
  }
  check(id: string, revision: string, request: hooks.CompactionHookRequest) {
    if (id !== this.id || revision !== this.revision || request.stage !== this.stage || !ownedValueEqual(request.model, this.record.input.model) || request.conversation_id !== this.record.conversation_id || request.turn_id !== this.record.turn_id || isNilUuid(request.operation_id) || !this.allowed()) {
      throw new HookConfigError();
    }
  }
}

export class DeferredHook extends hooks.CompactionHooks {
  constructor(readonly handler: ConfiguredHook, readonly state: Authority, readonly workspace: HookWorkspaceSource, readonly writer: AsyncMutex<undefined>) {
    super();
  }
  async execute(request: hooks.CompactionHookRequest, signal?: AbortSignal): Promise<hooks.CompactionHookResult> {
    const failed = () => hooks.CompactionHookResult.withoutContext('failed');
    return this.writer.run(async () => {
      if (signal?.aborted)
        throw new ModelError('Canceled');
      try {
        this.state.check(this.handler.id, this.state.revision, request);
      } catch {
        return failed();
      }
      let workspace, process;
      try {
        workspace = await this.workspace.prepare(this.state.record, signal);
        if (signal?.aborted)
          throw new ModelError('Canceled');
        process = this.handler.candidateIn(workspace.directory);
      } catch {
        return failed();
      }
      const launcher = workspace.launcher((_scope, request) => {
        try {
          this.state.check(this.state.id, this.state.revision, request);
        } catch {
          throw new HookCommandError();
        }
      });
      const source = new FrozenCommand(this.handler.id, this.state.revision, this.state, structuredClone(this.state.record.input.model), request.stage, {
        process,
        transcript_path: null,
        launcher,
      });
      let hook;
      try {
        hook = new ProcessCompactionHooks(source, this.handler.timeout, this.handler.output_bytes);
      } catch {
        return failed();
      }
      return hook.runWithContext(request, signal);
    });
  }
  override acceptsRequest(request: hooks.CompactionHookRequest) {
    const value = request.stage === 'sessionStartCompact' ? 'compact' : request.phase === 'manual' ? 'manual' : 'auto';
    return matchesHookMatcher(this.handler.matcher, value);
  }
  override validateRequest(request: hooks.CompactionHookRequest) {
    if (this.handler.matcher === null)
      return;
    try {
      this.state.check(this.handler.id, this.state.revision, request);
    } catch {
      throw new hooks.HookContextError();
    }
  }
  notify(_request: hooks.CompactionHookRequest, _notification: hooks.CompactionHookNotification): void { }
  async run(request: hooks.CompactionHookRequest, signal?: AbortSignal) {
    return (await this.execute(request, signal)).outcome;
  }
  override runWithContext(request: hooks.CompactionHookRequest, signal?: AbortSignal) {
    return this.execute(request, signal);
  }
}
