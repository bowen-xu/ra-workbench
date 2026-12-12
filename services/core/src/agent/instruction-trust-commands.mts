// Original agent/instruction_trust_commands.rs, c54f796. User settings only; never model tools or caller paths.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../storage/index.mts';
import { inspectInstructionRoot } from './instructions.mts';
import * as trust from './repository/instruction-trust.mts';
import { commandWorker } from './resource-command-worker.mts';

export interface ReadRequest {
  resourceId: string;
}

export interface UpdateRequest {
  resourceId: string;
  expectedRevision: bigint;
  granted: boolean;
}

export interface TrustResponse {
  schemaVersion: number;
  resourceId: string;
  revision: bigint;
  granted: boolean;
  rootMatches: boolean;
}
export const ReadRequestSerde = defineSerde<ReadRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: { resourceId: { shape: { kind: 'uuid' } } },
});
export const UpdateRequestSerde = defineSerde<UpdateRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    resourceId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    granted: { shape: { kind: 'bool' } },
  },
});
export const TrustResponseSerde = defineSerde<TrustResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u32' } },
    resourceId: { shape: { kind: 'uuid' } },
    revision: { shape: { kind: 'u64' } },
    granted: { shape: { kind: 'bool' } },
    rootMatches: { shape: { kind: 'bool' } },
  },
});

export class TrustCommandError extends Error {
  constructor(readonly kind: 'InvalidInput' | 'Conflict' | 'Unavailable') {
    super(kind);
    this.name = 'TrustCommandError';
  }
  toJSON() {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const TrustCommandErrorSerde = defineSerde<TrustCommandError>({
  kind: 'custom',
  read() {
    throw new Error('instruction trust error is serialize-only');
  },
  write(value) {
    return (value as TrustCommandError).toJSON();
  },
});

function error(value: unknown): TrustCommandError {
  if (!(value instanceof trust.TrustError))
    throw value;
  return new TrustCommandError(value.code === 'Conflict' ? 'Conflict' : 'Unavailable');
}

export async function root(store: AppStore, id: string): Promise<string> {
  try {
    return join(await realpath(store.workspaceResourceDirectory()), id, 'source');
  } catch {
    throw new TrustCommandError('Unavailable');
  }
}

export async function read(store: AppStore, id: string): Promise<TrustResponse> {
  if (isNilUuid(id))
    throw new TrustCommandError('InvalidInput');
  let confirmed;
  try {
    confirmed = await trust.confirmed(store, id);
  } catch (cause) {
    throw error(cause);
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new TrustCommandError('Unavailable');
  }
  try {
    let state;
    try {
      state = await trust.read(guard.raw, id, confirmed);
    } catch (cause) {
      throw error(cause);
    }
    let rootMatches = false;
    if (state?.granted) {
      let inspected: {
        ok: true;
        value: boolean;
      } | {
        ok: false;
        cause: unknown;
      } | null = null;
      try {
        inspected = await inspectInstructionRoot(await root(store, id), async (identity) => {
          try {
            return { ok: true, value: await trust.isTrusted(guard.raw, id, identity, confirmed) } as const;
          } catch (cause) {
            return { ok: false, cause } as const;
          }
        });
      } catch { /* Original root/inspection failures become false; the inner repository error remains distinct. */
        /* Original root/inspection failures become false; the inner repository error remains distinct. */
      }
      if (inspected !== null) {
        if (!inspected.ok)
          throw error(inspected.cause);
        rootMatches = inspected.value;
      }
    }
    return {
      schemaVersion: 1,
      resourceId: id,
      revision: state?.revision ?? 0n,
      granted: state?.granted ?? false,
      rootMatches,
    };
  } finally {
    await guard.close();
  }
}

export async function update(store: AppStore, request: UpdateRequest): Promise<TrustResponse> {
  const { resourceId: id } = request;
  if (isNilUuid(id) || request.expectedRevision >= 9007199254740991n) {
    throw new TrustCommandError('InvalidInput');
  }
  let confirmed;
  try {
    confirmed = await trust.confirmed(store, id);
  } catch (cause) {
    throw error(cause);
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new TrustCommandError('Unavailable');
  }
  try {
    let revision: bigint;
    if (request.granted) {
      const path = await root(store, id);
      let inspected;
      try {
        inspected = await inspectInstructionRoot(path, async (identity) => {
          try {
            return {
              ok: true,
              value: await trust.update(guard.raw, id, request.expectedRevision, identity, true, confirmed),
            } as const;
          } catch (cause) {
            return { ok: false, cause } as const;
          }
        });
      } catch {
        throw new TrustCommandError('Unavailable');
      }
      if (!inspected.ok)
        throw error(inspected.cause);
      revision = inspected.value.revision;
    } else {
      try {
        revision = await trust.revoke(guard.raw, id, request.expectedRevision, confirmed);
      } catch (cause) {
        throw error(cause);
      }
    }
    return {
      schemaVersion: 1,
      resourceId: id,
      revision,
      granted: request.granted,
      rootMatches: request.granted,
    };
  } finally {
    await guard.close();
  }
}
export const agentReadWorkspaceInstructionTrust = (store: AppStore, request: ReadRequest): Promise<TrustResponse> => commandWorker(() => read(store, request.resourceId), () => new TrustCommandError('Unavailable'));
export const agentUpdateWorkspaceInstructionTrust = (store: AppStore, request: UpdateRequest): Promise<TrustResponse> => commandWorker(() => update(store, request), () => new TrustCommandError('Unavailable'));
