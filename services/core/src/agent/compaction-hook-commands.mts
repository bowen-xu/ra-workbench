// Original compaction_hook_commands.rs, c54f796. User settings only; IPC carries identities/fingerprints, never native paths or executable plans.
import { lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/app-store.mts';
import { AgentHost } from './model.mts';
import type { InstructionRootIdentity } from './instructions.mts';
import { SqliteHookConsent } from './compaction-hook-config/consent.mts';
import { load } from './compaction-hook-config/source.mts';
import type { HookConfiguration } from './compaction-hook-config.mts';
import { NativeHookSpillStore } from './compaction-hook-spill/native.mts';
import { GrantKey, TrustError } from './repository/compaction-hook-trust.mts';

export const Host = {
  Writing: 'writing',
  Reading: 'reading',
  Review: 'review',
  Notes: 'notes',
} as const;
export type Host = typeof Host[keyof typeof Host];
export const HostSerde = defineSerde<Host>({
  kind: 'enum',
  variants: Object.values(Host).map(name => ({
    name,
    unit: true,
    shape: { kind: 'unit' },
  })),
});

export function native(host: Host): AgentHost {
  switch (host) {
    case Host.Writing: return AgentHost.Writing;
    case Host.Reading: return AgentHost.Reading;
    case Host.Review: return AgentHost.Review;
    case Host.Notes: return AgentHost.Notes;
  }
}

export interface Scope {
  readonly host: Host;
  readonly model: ModelIdentity;
}

export interface ApproveRequest {
  readonly scope: Scope;
  readonly handler_id: string;
  readonly expected_revision: bigint;
  readonly fingerprint: string;
}

export interface RevokeRequest {
  readonly scope: Scope;
  readonly handler_id: string;
  readonly expected_revision: bigint;
}

export interface HandlerReview {
  readonly handler_id: string;
  readonly stage: string;
  readonly enabled: boolean;
  readonly fingerprint: string;
  readonly revision: bigint;
  readonly granted: boolean;
  readonly matches_current: boolean;
}

export interface Review {
  readonly schema_version: number;
  readonly handlers: readonly HandlerReview[];
}

export interface Decision {
  readonly schema_version: number;
  readonly revision: bigint;
  readonly granted: boolean;
}
export const ScopeSerde = defineSerde<Scope>({
  kind: 'struct',
  denyUnknown: true,
  fields: { host: { shape: HostSerde.shape }, model: { shape: ModelIdentitySerde.shape } },
});
const requestShape = (approve: boolean): Shape => ({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    scope: { shape: ScopeSerde.shape },
    handlerId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    ...(approve ? { fingerprint: { shape: { kind: 'string' } as Shape } } : {}),
  },
});
export const ApproveRequestSerde = defineSerde<ApproveRequest>({
  kind: 'transform',
  shape: requestShape(true),
  decode(value) {
    const v = value as {
      scope: Scope;
      handlerId: string;
      expectedRevision: bigint;
      fingerprint: string;
    };
    return {
      scope: v.scope,
      handler_id: v.handlerId,
      expected_revision: v.expectedRevision,
      fingerprint: v.fingerprint,
    };
  },
  encode(value) {
    const v = value as ApproveRequest;
    return {
      scope: v.scope,
      handlerId: v.handler_id,
      expectedRevision: v.expected_revision,
      fingerprint: v.fingerprint,
    };
  },
});
export const RevokeRequestSerde = defineSerde<RevokeRequest>({
  kind: 'transform',
  shape: requestShape(false),
  decode(value) {
    const v = value as {
      scope: Scope;
      handlerId: string;
      expectedRevision: bigint;
    };
    return {
      scope: v.scope,
      handler_id: v.handlerId,
      expected_revision: v.expectedRevision,
    };
  },
  encode(value) {
    const v = value as RevokeRequest;
    return {
      scope: v.scope,
      handlerId: v.handler_id,
      expectedRevision: v.expected_revision,
    };
  },
});
const handlerReviewWire: Shape = {
  kind: 'struct',
  denyUnknown: false,
  fields: {
    handlerId: { shape: { kind: 'uuid' } },
    stage: { shape: { kind: 'string' } },
    enabled: { shape: { kind: 'bool' } },
    fingerprint: { shape: { kind: 'string' } },
    revision: { shape: { kind: 'u64' } },
    granted: { shape: { kind: 'bool' } },
    matchesCurrent: { shape: { kind: 'bool' } },
  },
};
export const HandlerReviewSerde = defineSerde<HandlerReview>({
  kind: 'transform',
  shape: handlerReviewWire,
  decode(value) {
    const v = value as {
      handlerId: string;
      stage: string;
      enabled: boolean;
      fingerprint: string;
      revision: bigint;
      granted: boolean;
      matchesCurrent: boolean;
    };
    return {
      handler_id: v.handlerId,
      stage: v.stage,
      enabled: v.enabled,
      fingerprint: v.fingerprint,
      revision: v.revision,
      granted: v.granted,
      matches_current: v.matchesCurrent,
    };
  },
  encode(value) {
    const v = value as HandlerReview;
    return {
      handlerId: v.handler_id,
      stage: v.stage,
      enabled: v.enabled,
      fingerprint: v.fingerprint,
      revision: v.revision,
      granted: v.granted,
      matchesCurrent: v.matches_current,
    };
  },
});
export const ReviewSerde = defineSerde<Review>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      handlers: { shape: { kind: 'array', item: HandlerReviewSerde.shape } },
    },
  },
  decode(value) {
    const v = value as {
      schemaVersion: number;
      handlers: HandlerReview[];
    };
    return { schema_version: v.schemaVersion, handlers: v.handlers };
  },
  encode(value) {
    const v = value as Review;
    return { schemaVersion: v.schema_version, handlers: v.handlers };
  },
});
export const DecisionSerde = defineSerde<Decision>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: false,
    fields: {
      schemaVersion: { shape: { kind: 'u8' } },
      revision: { shape: { kind: 'u64' } },
      granted: { shape: { kind: 'bool' } },
    },
  },
  decode(value) {
    const v = value as {
      schemaVersion: number;
      revision: bigint;
      granted: boolean;
    };
    return {
      schema_version: v.schemaVersion,
      revision: v.revision,
      granted: v.granted,
    };
  },
  encode(value) {
    const v = value as Decision;
    return {
      schemaVersion: v.schema_version,
      revision: v.revision,
      granted: v.granted,
    };
  },
});

export class HookConsentError extends Error {
  constructor(readonly code: 'InvalidInput' | 'Conflict' | 'Unavailable') {
    super(code);
  }
  static from(error: unknown): HookConsentError {
    if (error instanceof HookConsentError)
      return error;
    return new HookConsentError(error instanceof TrustError ? error.code === 'Invalid' ? 'InvalidInput' : error.code === 'Conflict' ? 'Conflict' : 'Unavailable' : 'Unavailable');
  }
}
const errorWire = defineSerde<'invalidInput' | 'conflict' | 'unavailable'>({
  kind: 'enum',
  variants: ['invalidInput', 'conflict', 'unavailable'].map(name => ({
    name,
    unit: true,
    shape: { kind: 'unit' },
  })),
});
export const ErrorSerde = defineSerde<HookConsentError>({
  kind: 'transform',
  shape: errorWire.shape,
  decode(value) {
    return new HookConsentError(value === 'invalidInput' ? 'InvalidInput' : value === 'conflict' ? 'Conflict' : 'Unavailable');
  },
  encode(value) {
    return (value as HookConsentError).code === 'InvalidInput' ? 'invalidInput' : (value as HookConsentError).code === 'Conflict' ? 'conflict' : 'unavailable';
  },
});
const fingerprintWire = defineSerde<readonly [number, string, bigint, bigint, string, Scope, string]>({
  kind: 'tuple',
  items: [
    { kind: 'u8' },
    { kind: 'string' },
    { kind: 'u64' },
    { kind: 'u64' },
    { kind: 'string' },
    ScopeSerde.shape,
    { kind: 'uuid' },
  ],
});

export class Snapshot {
  constructor(readonly path: string, readonly device: bigint, readonly inode: bigint, readonly configuration: HookConfiguration) { }
  identity(): InstructionRootIdentity {
    return {
      canonicalPath: this.path,
      device: this.device,
      inode: this.inode,
    };
  }
  fingerprint(scope: Scope, id: string): string {
    try {
      return createHash('sha256').update(fingerprintWire.encode([1, this.path, this.device, this.inode, this.configuration.revision(), scope, id])).digest('hex');
    } catch {
      throw new HookConsentError('Unavailable');
    }
  }
}

export class HookConsentService {
  constructor(readonly root: string, readonly consentController: SqliteHookConsent, readonly store: AppStore) { }
  static fromAppStore(store: AppStore) {
    return new HookConsentService(store.agentConfigurationDirectory(), new SqliteHookConsent(store.sharedAgentConnection()), store);
  }
  consent() {
    return this.consentController;
  }
  outputStore() {
    return new NativeHookSpillStore(this.store);
  }
  outputReader() {
    return new NativeHookSpillStore(this.store);
  }
  key(scope: Scope, id: string) {
    try {
      return GrantKey.new(this.root, id, native(scope.host), structuredClone(scope.model));
    } catch (error) {
      throw HookConsentError.from(error);
    }
  }
  async snapshot(): Promise<Snapshot | null> {
    try {
      await lstat(this.root);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT')
        return null;
      throw new HookConsentError('Unavailable');
    }
    let identity: readonly [bigint, bigint] | null = null;
    let configuration;
    try {
      configuration = await load(this.root, root => {
        identity = [root.device, root.inode];
      });
    } catch {
      throw new HookConsentError('Unavailable');
    }
    if (configuration === null)
      return null;
    if (identity === null)
      throw new HookConsentError('Unavailable');
    return new Snapshot(this.root, identity[0], identity[1], configuration);
  }
  async review(scope: Scope): Promise<Review> {
    const snapshot = await this.snapshot();
    const handlers: HandlerReview[] = [];
    if (snapshot !== null) {
      for (const handler of snapshot.configuration.handlers()) {
        const stage = handler.stage.kind === 'compaction' ? handler.stage.stage : handler.stage.kind === 'stop' ? 'stop' : 'subagentStop';
        if (stage === null)
          throw new HookConsentError('Unavailable');
        let state;
        try {
          state = await this.consentController.read(this.key(scope, handler.id));
        } catch (error) {
          throw HookConsentError.from(error);
        }
        handlers.push({
          handler_id: handler.id,
          stage,
          enabled: handler.enabled,
          fingerprint: snapshot.fingerprint(scope, handler.id),
          revision: state?.revision ?? 0n,
          granted: state?.granted ?? false,
          matches_current: handler.enabled && state !== null && state.allows(this.key(scope, handler.id), snapshot.identity(), snapshot.configuration.revision()),
        });
      }
    }
    return { schema_version: 1, handlers };
  }
  async approve(request: ApproveRequest): Promise<Decision> {
    const key = this.key(request.scope, request.handler_id);
    if (!/^[0-9a-f]{64}$/u.test(request.fingerprint)) {
      throw new HookConsentError('InvalidInput');
    }
    const snapshot = await this.snapshot();
    if (snapshot === null || !snapshot.configuration.handlers().some(handler => handler.id === request.handler_id && handler.enabled) || snapshot.fingerprint(request.scope, request.handler_id) !== request.fingerprint) {
      throw new HookConsentError('Conflict');
    }
    let state;
    try {
      state = await this.consentController.update(key, request.expected_revision, snapshot.identity(), snapshot.configuration.revision(), true);
    } catch (error) {
      throw HookConsentError.from(error);
    }
    return {
      schema_version: 1,
      revision: state.revision,
      granted: state.granted,
    };
  }
  async revoke(request: RevokeRequest): Promise<Decision> {
    let state;
    try {
      state = await this.consentController.revoke(this.key(request.scope, request.handler_id), request.expected_revision);
    } catch (error) {
      throw HookConsentError.from(error);
    }
    return {
      schema_version: 1,
      revision: state.revision,
      granted: state.granted,
    };
  }
}
export const agentReviewCompactionHooks = (service: HookConsentService, scope: Scope) => service.review(scope);
export const agentApproveCompactionHook = (service: HookConsentService, request: ApproveRequest) => service.approve(request);
export const agentRevokeCompactionHook = (service: HookConsentService, request: RevokeRequest) => service.revoke(request);
