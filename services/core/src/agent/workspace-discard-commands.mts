// Original workspace_discard_commands: user-owned discard confirmation/recovery.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../storage/index.mts';
import { Confirmation, ConfirmationSerde, Scope, Error as CommandError } from './workspace-commands.mts';
import * as workspaces from './repository/execution-workspaces.mts';
import * as discard from './repository/execution-workspaces/discard.mts';
import { WorkerRetention } from './repository/catalog/worker-retention.mts';
import { confirmBoundWorkspace } from './workspace-scope.mts';

export * as actions from './workspace-discard-commands/actions.mts';

export class DiscardConfirmation {
  constructor(readonly operationId: string, readonly binding: Confirmation, readonly environmentId: string, readonly inventoryHash: string) { }
  native(): discard.Request {
    const request = new discard.Request(this.operationId, this.binding.binding(), this.environmentId, this.inventoryHash);
    try {
      request.validate();
    } catch {
      throw new CommandError('InvalidInput');
    }
    return request;
  }
  static from(request: discard.Request): DiscardConfirmation {
    const b = request.binding;
    return new DiscardConfirmation(request.operation_id, new Confirmation(new Scope(b.conversation_id, b.request_id, b.resource_id, b.context_snapshot_id), b.turn_id, b.lease_id, b.manifest_hash), request.environment_id, request.inventory_hash);
  }
}
export const DiscardConfirmationSerde = defineSerde<DiscardConfirmation>({
  kind: 'transform',
  shape: {
    kind: 'struct',
    denyUnknown: true,
    fields: {
      operationId: { shape: { kind: 'uuid' } },
      binding: { shape: ConfirmationSerde.shape },
      environmentId: { shape: { kind: 'string' } },
      inventoryHash: { shape: { kind: 'string' } },
    },
  },
  decode(value) {
    const v = value as DiscardConfirmation;
    return new DiscardConfirmation(v.operationId, v.binding, v.environmentId, v.inventoryHash);
  },
  encode(value) {
    return value;
  },
});
export type RecoveryState = 'pending' | 'complete';

export interface Recovery {
  schemaVersion: number;
  confirmation: DiscardConfirmation;
  state: RecoveryState;
}
export const RecoverySerde = defineSerde<Recovery>({
  kind: 'custom',
  read() {
    throw new Error('discard recovery is serialize-only');
  },
  write(input) {
    const value = input as Recovery;
    const confirmation = decodeJsonValue(DiscardConfirmationSerde.encode(value.confirmation));
    if (!isJsonObject(confirmation)) {
      throw new TypeError('discard confirmation must encode an object');
    }
    return {
      schemaVersion: value.schemaVersion,
      ...confirmation,
      state: value.state,
    };
  },
});

export async function lookup(store: AppStore, scope: Scope): Promise<Recovery | null> {
  scope.validate();
  const retention = new WorkerRetention();
  try {
    try {
      return await retention.spawn(async () => {
        let confirmed;
        try {
          confirmed = await confirmBoundWorkspace({ store }, scope.receipt());
        } catch (cause) {
          if (cause instanceof workspaces.WorkspaceError) {
            throw new CommandError(cause.code === 'Storage' ? 'Unavailable' : cause.code);
          }
          throw cause;
        }
        let db;
        try {
          db = await store.connection();
        } catch {
          throw new CommandError('Unavailable');
        }
        try {
          try {
            await db.raw.exec('begin');
          } catch {
            throw new CommandError('Unavailable');
          }
          try {
            let found;
            try {
              found = await discard.recovery.find(db.raw, scope.conversationId, scope.requestId, scope.resourceId, scope.contextSnapshotId, confirmed);
            } catch (cause) {
              if (cause instanceof workspaces.WorkspaceError) {
                throw new CommandError(cause.code === 'Storage' ? 'Unavailable' : cause.code);
              }
              throw cause;
            }
            if (found === null)
              return null;
            const [request, state] = found;
            return {
              schemaVersion: 1,
              confirmation: DiscardConfirmation.from(request),
              state: state === 'Pending' ? 'pending' : 'complete',
            };
          } finally {
            if (db.raw.inTransaction) {
              try {
                await db.raw.exec('rollback');
              } catch { }
            }
          }
        } finally {
          await db.close();
        }
      });
    } catch (cause) {
      if (cause instanceof CommandError)
        throw cause;
      throw new CommandError('Unavailable');
    }
  } finally {
    await retention[Symbol.asyncDispose]();
  }
}
export const agentFindWorkspaceDiscard = lookup;
