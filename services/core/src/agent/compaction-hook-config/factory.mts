// Original compaction_hook_config/factory.rs, c54f796. Deterministic fixed sources and task-owned preparation.
import path from 'node:path';
import { ModelError } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import type { AgentHost } from '../model.mts';
import type { InstructionRootIdentity } from '../instructions.mts';
import type { CompactionHookFactory, PreparedCompactionHooks } from '../compaction-hook-factory.mts';
import type { AuthorizedHookCommand } from '../compaction-hook-process.mts';
import { HookConfigError, type HookInvocationAuthority, type ConfiguredHook } from '../compaction-hook-config.mts';
import { load } from './source.mts';
import { ConsentedHookFactory } from './factory/consented.mts';
import { OfflineAuthority, type HookSandboxPaths } from './factory/sandbox.mts';
import type { SqliteHookConsent } from './consent.mts';

export interface ConfigurationAuthority extends HookInvocationAuthority {
  authorizeSource(root: InstructionRootIdentity, host: AgentHost, record: SubmissionRecord): void | Promise<void>;
  authorizeCommand(root: InstructionRootIdentity, handler: ConfiguredHook, revision: string, host: AgentHost, record: SubmissionRecord): AuthorizedHookCommand | Promise<AuthorizedHookCommand>;
}

export class PreparationOwner implements Disposable {
  active = true;
  readonly abort = () => {
    this.active = false;
  };
  constructor(readonly signal?: AbortSignal) {
    if (signal?.aborted)
      this.active = false;
    signal?.addEventListener('abort', this.abort, { once: true });
  }
  [Symbol.dispose]() {
    this.active = false;
    this.signal?.removeEventListener('abort', this.abort);
  }
}

export class LiveAuthority implements HookInvocationAuthority {
  constructor(readonly policy: ConfigurationAuthority, readonly conversation_id: string, readonly turn_id: string) { }
  check(id: string, revision: string, request: hooks.CompactionHookRequest) {
    if (request.conversation_id !== this.conversation_id || request.turn_id !== this.turn_id) {
      throw new HookConfigError();
    }
    return this.policy.check(id, revision, request);
  }
}

export class ConfiguredHookFactory implements CompactionHookFactory {
  private constructor(readonly roots: readonly string[], readonly authority: ConfigurationAuthority, readonly observer: hooks.HookHandlerObserver) { }
  static new(root: string, authority: ConfigurationAuthority, observer: hooks.HookHandlerObserver) {
    return this.fromRoots([root], authority, observer);
  }
  static fromRoots(roots: readonly string[], authority: ConfigurationAuthority, observer: hooks.HookHandlerObserver) {
    if (roots.length < 1 || roots.length > 32 || roots.some(root => !path.isAbsolute(root)) || new Set(roots).size !== roots.length) {
      throw new HookConfigError();
    }
    return new ConfiguredHookFactory([...roots], authority, observer);
  }
  withOfflineSandbox(paths: HookSandboxPaths) {
    return ConfiguredHookFactory.fromRoots(this.roots, new OfflineAuthority(this.authority, paths), this.observer);
  }
  withConsent(consent: SqliteHookConsent) {
    return new ConsentedHookFactory(this, consent);
  }
  async prepare(host: AgentHost, record: SubmissionRecord, signal?: AbortSignal): Promise<PreparedCompactionHooks> {
    using owner = new PreparationOwner(signal);
    const frozen = structuredClone(record);
    const live = new LiveAuthority(this.authority, frozen.conversation_id, frozen.turn_id);
    const configurations: {
      identity: InstructionRootIdentity;
      configuration: NonNullable<Awaited<ReturnType<typeof load>>>;
    }[] = [];
    for (const root of this.roots) {
      if (!owner.active)
        throw new ModelError('Canceled');
      let identity: InstructionRootIdentity | undefined;
      let configuration;
      try {
        configuration = await load(root, async (source) => {
          if (!owner.active)
            throw new HookConfigError();
          await this.authority.authorizeSource(source, host, frozen);
          identity = { ...source };
          if (!owner.active)
            throw new HookConfigError();
        });
      } catch {
        throw new ModelError('Unavailable');
      }
      if (configuration === null)
        continue;
      if (identity === undefined)
        throw new ModelError('Unavailable');
      configurations.push({ identity, configuration });
    }
    if (configurations.length === 0)
      return null;
    const ids = new Set<string>();
    for (const { configuration } of configurations) {
      for (const handler of configuration.handlers()) {
        if (!handler.enabled)
          continue;
        if (ids.has(handler.id))
          throw new ModelError('Unavailable');
        ids.add(handler.id);
        if (ids.size > 32)
          throw new ModelError('Unavailable');
      }
    }
    const handlers: hooks.CompactionHookHandler[] = [];
    for (const { identity, configuration } of configurations) {
      try {
        handlers.push(...await configuration.authorizedHandlers(frozen.input.model, async (handler, revision) => {
          if (!owner.active)
            throw new HookConfigError();
          const plan = await this.authority.authorizeCommand(identity, handler, revision, host, frozen);
          if (!owner.active)
            throw new HookConfigError();
          return plan;
        }, live));
      } catch {
        throw new ModelError('Unavailable');
      }
    }
    try {
      return new hooks.ConcurrentCompactionHooks(handlers, this.observer);
    } catch {
      throw new ModelError('Unavailable');
    }
  }
}
export * as consented from './factory/consented.mts';
export * as sandbox from './factory/sandbox.mts';
