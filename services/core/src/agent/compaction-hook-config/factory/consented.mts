// Original compaction_hook_config/factory/consented.rs, c54f796. Bindings live for the prepared owner, never a detached permission snapshot.
import { ModelError } from '@research-assistant/agent-core/model';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { AgentHost } from '../../model.mts';
import type { InstructionRootIdentity } from '../../instructions.mts';
import { GrantKey } from '../../repository/compaction-hook-trust.mts';
import { HookConfigError, type ConfiguredHook } from '../../compaction-hook-config.mts';
import { ConfiguredHookFactory, type ConfigurationAuthority } from '../factory.mts';
import type { LiveHookGrant, SqliteHookConsent } from '../consent.mts';
import type { CompactionHookFactory } from '../../compaction-hook-factory.mts';

interface Binding {
  readonly id: string;
  readonly revision: string;
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly key: GrantKey;
  readonly grant: LiveHookGrant;
}

export class ScopedAuthority implements ConfigurationAuthority, Disposable {
  readonly bindings: Binding[] = [];
  constructor(readonly inner: ConfigurationAuthority, readonly consent: SqliteHookConsent, readonly host: AgentHost, readonly record: SubmissionRecord) { }
  matches(host: AgentHost, record: SubmissionRecord) {
    return host === this.host && ownedValueEqual(record, this.record);
  }
  authorizeSource(root: InstructionRootIdentity, host: AgentHost, record: SubmissionRecord) {
    if (!this.matches(host, record))
      throw new HookConfigError();
    return this.inner.authorizeSource(root, host, record);
  }
  async authorizeCommand(root: InstructionRootIdentity, handler: ConfiguredHook, revision: string, host: AgentHost, record: SubmissionRecord) {
    if (!this.matches(host, record))
      throw new HookConfigError();
    let key, grant;
    try {
      key = GrantKey.new(root.canonicalPath, handler.id, host, record.input.model);
      grant = await this.consent.load(key);
    } catch {
      throw new HookConfigError();
    }
    if (!grant.allows(key, root, revision)) {
      grant[Symbol.dispose]();
      throw new HookConfigError();
    }
    let plan;
    try {
      plan = await this.inner.authorizeCommand(root, handler, revision, host, record);
    } catch {
      grant[Symbol.dispose]();
      throw new HookConfigError();
    }
    if (this.bindings.length >= 32 || this.bindings.some(binding => binding.id === handler.id)) {
      grant[Symbol.dispose]();
      throw new HookConfigError();
    }
    if (this.bindings.length >= 32 || this.bindings.some(binding => binding.id === handler.id)) {
      grant[Symbol.dispose]();
      throw new HookConfigError();
    }
    this.bindings.push({
      id: handler.id,
      revision,
      path: root.canonicalPath,
      device: root.device,
      inode: root.inode,
      key,
      grant,
    });
    return plan;
  }
  check(id: string, revision: string, request: hooks.CompactionHookRequest) {
    if (request.conversation_id !== this.record.conversation_id || request.turn_id !== this.record.turn_id || !ownedValueEqual(request.model, this.record.input.model)) {
      throw new HookConfigError();
    }
    const binding = this.bindings.find(binding => binding.id === id && binding.revision === revision);
    if (binding === undefined || !binding.grant.allows(binding.key, {
      canonicalPath: binding.path,
      device: binding.device,
      inode: binding.inode,
    }, revision)) {
      throw new HookConfigError();
    }
    return this.inner.check(id, revision, request);
  }
  [Symbol.dispose]() {
    for (const binding of this.bindings.splice(0))
      binding.grant[Symbol.dispose]();
  }
}
// Explicit replacement for the original Arc chain's deterministic final drop. Real runner disposal remains a composition gate.
class ConsentOwner extends hooks.CompactionHooks implements AsyncDisposable {
  constructor(readonly inner: hooks.CompactionHooks, readonly authority: ScopedAuthority) {
    super();
  }
  notify(...args: Parameters<hooks.CompactionHooks['notify']>) {
    return this.inner.notify(...args);
  }
  run(...args: Parameters<hooks.CompactionHooks['run']>) {
    return this.inner.run(...args);
  }
  override runWithContext(...args: Parameters<hooks.CompactionHooks['runWithContext']>) {
    return this.inner.runWithContext(...args);
  }
  override handlerIds(...args: Parameters<hooks.CompactionHooks['handlerIds']>) {
    return this.inner.handlerIds(...args);
  }
  override acceptsRequest(...args: Parameters<hooks.CompactionHooks['acceptsRequest']>) {
    return this.inner.acceptsRequest(...args);
  }
  override handlerIdsFor(...args: Parameters<hooks.CompactionHooks['handlerIdsFor']>) {
    return this.inner.handlerIdsFor(...args);
  }
  override validateRequest(...args: Parameters<hooks.CompactionHooks['validateRequest']>) {
    return this.inner.validateRequest(...args);
  }
  override runWithHandlerObserver(...args: Parameters<hooks.CompactionHooks['runWithHandlerObserver']>) {
    return this.inner.runWithHandlerObserver(...args);
  }
  override prepareContext(...args: Parameters<hooks.CompactionHooks['prepareContext']>) {
    return this.inner.prepareContext(...args);
  }
  async [Symbol.asyncDispose]() {
    this.authority[Symbol.dispose]();
  }
}

export class ConsentedHookFactory implements CompactionHookFactory {
  constructor(readonly configured: ConfiguredHookFactory, readonly consent: SqliteHookConsent) { }
  async prepare(host: AgentHost, record: SubmissionRecord, signal?: AbortSignal) {
    const authority = new ScopedAuthority(this.configured.authority, this.consent, host, structuredClone(record));
    let retained = false;
    try {
      let factory;
      try {
        factory = ConfiguredHookFactory.fromRoots(this.configured.roots, authority, this.configured.observer);
      } catch {
        throw new ModelError('Unavailable');
      }
      const hooks = await factory.prepare(host, record, signal);
      if (hooks === null)
        return null;
      retained = true;
      return new ConsentOwner(hooks, authority);
    } finally {
      if (!retained)
        authority[Symbol.dispose]();
    }
  }
}
