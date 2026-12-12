import { integer as sqlInteger } from '../../../storage/sql-values.mts';
// Original workspace_application_commands/undo/discovery.rs: read-only discovery in one original SQL snapshot.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../../../storage/index.mts';
import type { Connection } from '../../../storage/connection.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { Error as CommandError, confirmedScope } from '../../workspace-commands.mts';
import type { CheckpointRecord } from '../../workspace-checkpoint-contracts.mts';
import { WorkerRetention } from '../../repository/catalog/worker-retention.mts';
import * as applications from '../../repository/proposal-applications.mts';
import type { ApplicationScope } from '../../repository/proposal-applications.mts';
import * as undos from '../../repository/proposal-undos.mts';
import { ResponseSerde, type Response } from '../undo.mts';
import type { Scope } from '../../workspace-application-commands.mts';
import * as native from '../native.mts';
import * as pendingSave from '../pending-save.mts';

export interface ListRequest {
  resourceId: string;
  after: bigint | null;
  limit: number;
}
export const ListRequestSerde = defineSerde<ListRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    resourceId: { shape: { kind: 'uuid' } },
    after: { shape: { kind: 'option', item: { kind: 'u64' } } },
    limit: { shape: { kind: 'u8' } },
  },
});

export interface Entry {
  id: bigint;
  undo: Response;
}
export const EntrySerde = defineSerde<Entry>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    id: { shape: { kind: 'u64' } },
    undo: { shape: { kind: 'ref', resolve: () => ResponseSerde.shape } },
  },
});

export interface Page {
  schemaVersion: number;
  resourceId: string;
  items: readonly Entry[];
  nextCursor: bigint | null;
}
export const PageSerde = defineSerde<Page>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    resourceId: { shape: { kind: 'uuid' } },
    items: { shape: { kind: 'array', item: { kind: 'ref', resolve: () => EntrySerde.shape } } },
    nextCursor: { shape: { kind: 'option', item: { kind: 'u64' } } },
  },
});

export async function list(store: AppStore, request: ListRequest): Promise<Page> {
  if (request.resourceId === '00000000-0000-0000-0000-000000000000' || request.limit < 1 || request.limit > 64 || request.after !== null && (request.after === 0n || request.after > 9007199254740991n)) {
    throw new CommandError('InvalidInput');
  }
  const retention = new WorkerRetention();
  try {
    try {
      return await retention.spawn(async () => {
        try {
          return await listWithCheckpoints(store, request, async (db, scope, path) => {
            const read = store.workspaceCheckpointSource();
            if (read === null)
              throw Flow.original(new CommandError('Conflict'));
            try {
              return await read(db, scope.workspaceResource, path);
            } catch {
              throw Flow.original(new CommandError('Conflict'));
            }
          });
        } catch (cause) {
          if (Flow.isStatic(cause, (value): value is CommandError => value instanceof CommandError)) {
            throw cause.intoStatic();
          }
          throw cause;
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

export async function listWithCheckpoints<P>(store: AppStore, request: ListRequest, readCheckpoint: (db: Connection, scope: ApplicationScope, path: string) => Promise<CheckpointRecord | null>): Promise<Page> {
  const confirmed = await confirmedScope(store, request).catch((cause: unknown) => {
    throw Flow.original(cause);
  });
  let db;
  try {
    db = await store.connection();
  } catch {
    throw Flow.original(new CommandError('Unavailable'));
  }
  try {
    try {
      await db.raw.exec('begin');
    } catch {
      throw Flow.original(new CommandError('Unavailable'));
    }
    try {
      const items: Entry[] = [];
      let cursor = request.after, more = false;
      const parse = (value: string): string => {
        try {
          return applications.uuid(value);
        } catch {
          throw Flow.original(new CommandError('Conflict'));
        }
      };
      while (items.length <= request.limit) {
        let batch;
        try {
          batch = await db.raw.all(SQL_DISCOVERY, [request.resourceId, cursor, request.limit + 1]);
        } catch {
          throw Flow.original(new CommandError('Unavailable'));
        }
        if (batch.length === 0)
          break;
        for (const row of batch) {
          const id = sqlInteger(row.row_id);
          if (id === 0n || id > 9007199254740991n) {
            throw Flow.original(new CommandError('Conflict'));
          }
          cursor = id;
          const status = String(row.status);
          const undoId = parse(String(row.operation_id));
          const scope: Scope = {
            resourceId: request.resourceId,
            conversationId: parse(String(row.conversation_id)),
            proposalId: parse(String(row.proposal_id)),
            operationId: parse(String(row.original_id)),
          };
          if (status === 'applied' || status === 'rolled_back') {
            let editorTargets;
            try {
              editorTargets = await db.raw.all(SQL_EDITOR_TARGETS, [undoId]);
            } catch {
              throw Flow.original(new CommandError('Unavailable'));
            }
            let hasUnsaved = false;
            for (const target of editorTargets) {
              const phase = String(target.phase);
              if (!((status === 'applied' && phase === 'acknowledged') || (status === 'rolled_back' && phase === 'restored'))) {
                continue;
              }
              const expectedOp = status === 'applied' ? undoId : (target.restore_id == null ? null : String(target.restore_id));
              if (expectedOp === null)
                continue;
              const record = await readCheckpoint(db.raw, {
                workspaceResource: scope.resourceId,
                conversation: scope.conversationId,
                proposal: scope.proposalId,
                operation: undoId,
              }, String(target.relative_path));
              const receipt = record?.checkpoint.editorReceipt;
              if (record !== null && receipt !== null && receipt !== undefined && receipt.operationId === expectedOp && record.checkpoint.savedVersion < (receipt.stateVersion ?? record.checkpoint.version)) {
                hasUnsaved = true;
                break;
              }
            }
            if (!hasUnsaved)
              continue;
          }
          if (items.length >= request.limit) {
            more = true;
            break;
          }
          let stored;
          try {
            stored = await undos.readIn(db.raw, {
              workspaceResource: scope.resourceId,
              conversation: scope.conversationId,
              proposal: scope.proposalId,
              operation: scope.operationId,
            }, undoId, confirmed);
          } catch (cause) {
            throw Flow.original(native.error(cause));
          }
          if (stored === null)
            throw Flow.original(new CommandError('Conflict'));
          await pendingSave.validateWith(db.raw, scope, stored.application, stored.changes, path => readCheckpoint(db.raw, {
            workspaceResource: scope.resourceId,
            conversation: scope.conversationId,
            proposal: scope.proposalId,
            operation: stored.application.operation_id,
          }, path), confirmed);
          items.push({
            id,
            undo: {
              schemaVersion: 1,
              originalScope: { ...scope },
              undoId,
              result: native.project({ ...scope, operationId: undoId }, stored.application),
            },
          });
        }
        if (more || batch.length < request.limit + 1)
          break;
      }
      const result: Page = {
        schemaVersion: 1,
        resourceId: request.resourceId,
        items,
        nextCursor: more ? items.at(-1)?.id ?? null : null,
      };
      try {
        await db.raw.exec('commit');
      } catch {
        throw Flow.original(new CommandError('Unavailable'));
      }
      return result;
    } catch (cause) {
      if (cause instanceof Flow && cause.value.kind === 'need') {
        let rolledBack = false;
        try {
          await db.raw.exec('rollback');
          rolledBack = !db.raw.inTransaction;
        } catch { }
        if (!rolledBack) {
          db.requireRecovery();
          throw Flow.original(new CommandError('RecoveryRequired'));
        }
      }
      throw cause;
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
}

export async function agentListPendingWorkspaceUndos(store: AppStore, request: ListRequest): Promise<Page> {
  if (process.platform !== 'darwin') {
    throw new CommandError('UnsupportedPlatform');
  }
  return list(store, request);
}
const SQL_DISCOVERY = "select u.rowid as row_id,u.operation_id as operation_id,u.original_operation_id as original_id,c.id as proposal_id,c.conversation_id as conversation_id,a.status as status\n             from agent_proposal_undos u\n             join agent_proposal_applications a on a.id=u.operation_id and a.direction='undo'\n             join agent_change_sets c on c.id=a.change_set_id\n             where c.resource_id=?1 and u.rowid>coalesce(?2,0)\n             and (a.status in ('prepared','applying','recovery_required') or\n               (a.status in ('applied','rolled_back') and exists (\n                 select 1 from agent_proposal_application_files f\n                 where f.application_id=a.id and f.target_kind='editor'\n                   and ((a.status='applied' and f.phase='acknowledged')\n                     or (a.status='rolled_back' and f.phase='restored'))\n               )))\n             order by u.rowid limit ?3";
const SQL_EDITOR_TARGETS = "select f.relative_path,f.phase,r.restore_id from agent_proposal_application_files f left join agent_editor_restorations r on r.application_id=f.application_id and r.relative_path=f.relative_path where f.application_id=?1 and f.target_kind='editor'";
