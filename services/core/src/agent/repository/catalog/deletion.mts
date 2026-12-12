// Original catalog/deletion.rs, c54f796: deletion preserves legacy tombstone bytes and Data/physical settlement ownership.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { CatalogError, CatalogDataFailure, CatalogMutationError, ConversationDeletionError as E, validateConversationDeletionRequest, type CatalogDataFailureKind, type ConversationDeletionRequest as Request, type ConversationDeletionReceipt as Receipt, type ConversationSummary } from '@research-assistant/agent-core/conversation';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import { Database } from '../../../data-interface/database.mts';
import { DeletionFailure } from '../../../data-interface/sql-immediate/deletion.mts';
import { SqlImmediateDiagnostic } from '../../../data-interface/sql-immediate/types.mts';
import { SafeDatabaseError } from '../../../runtime-plugins/native/safe-database-error.mts';
import { WorkspaceStore, type WorkspaceLease } from '../../workspace.mts';
import { bindingKind, type SqliteConversationCatalog } from '../catalog.mts';
import { mutationError, status, workerFailure, runWorker } from './mutation.mts';
import { SnapshotExportError } from './export.mts';
import * as publication from './deletion/publication.mts';
import { workspaces, purgeWorkspaceFiles, holdWorkspaceFiles, type WorkspaceRow } from './deletion/workspace.mts';

export { deleteIn } from './deletion/publication.mts';

export class DeletionSqlError extends Error {
  constructor(readonly kind: 'Domain' | 'Sql', readonly original: E | unknown) {
    super(kind, { cause: original });
  }
}

export class PreparedDeletion implements AsyncDisposable {
  constructor(readonly value: Request, readonly hash: string, readonly workspaces: readonly WorkspaceRow[], readonly cleanupCompleteValue: boolean, readonly workspaceGuards: readonly WorkspaceLease[] = []) { }
  request(): Request {
    return this.value;
  }
  cleanupComplete(): boolean {
    return this.cleanupCompleteValue;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    for (const guard of [...this.workspaceGuards].reverse()) {
      await guard[Symbol.asyncDispose]();
    }
  }
}

export function deletionRequestHash(request: Request): string {
  return createHash('sha256').update(encodeCanonicalJsonValue({
    version: 1n,
    requestId: request.request_id,
    conversationId: request.conversation_id,
    bindingKind: request.binding === null ? null : bindingKind(request.binding.kind),
    resourceId: request.binding?.resourceId ?? null,
    title: request.expected_title,
    watermark: request.expected_durable_count,
    force: request.force,
  })).digest('hex');
}

export function receipt(request: Request): Receipt {
  return { request_id: request.request_id, conversation_id: request.conversation_id };
}

export async function replaySql(db: Connection, request: Request, hash: string): Promise<Receipt | null> {
  try {
    const saved = await db.get('select conversation_id,request_hash from agent_conversation_deletions where request_id=?1', [request.request_id]);
    if (saved === undefined)
      return null;
    if (saved.conversation_id !== request.conversation_id || saved.request_hash !== hash) {
      throw new DeletionSqlError('Domain', new E(new CatalogError('Conflict')));
    }
    return receipt(request);
  } catch (cause) {
    throw cause instanceof DeletionSqlError ? cause : new DeletionSqlError('Sql', cause);
  }
}

export function deletionReplaySql(db: Connection, request: Request) {
  return replaySql(db, request, deletionRequestHash(request));
}

export function checkSummary(summary: ConversationSummary, request: Request): void {
  if (!summary.archived)
    throw new E('NotArchived');
  if (summary.title !== request.expected_title || summary.durable_count !== request.expected_durable_count) {
    throw new E(new CatalogError('Conflict'));
  }
}

export function mutationFailure(cause: unknown): E {
  if (!(cause instanceof CatalogMutationError))
    throw cause;
  return new E(cause.failure);
}

export function workspaceFailure(operation_id: string, kind: CatalogDataFailureKind, phase: string, safe_cause: string): E {
  return new E(new CatalogDataFailure(kind, {
    operationId: operation_id,
    epoch: null,
    sqlFence: null,
    phase,
    sqliteCode: null,
    sqliteExtendedCode: null,
    safeCause: safe_cause,
  }));
}

export function failure(cause: unknown): E {
  if (!(cause instanceof DeletionFailure))
    throw cause;
  if (cause.kind === 'Domain') {
    if (!(cause.original instanceof E))
      throw cause.original;
    return cause.original;
  }
  if (cause.kind === 'Storage')
    return mutationFailure(mutationError(cause.original));
  const d = cause.original;
  if (!(d instanceof SqlImmediateDiagnostic))
    throw cause;
  return new E(new CatalogDataFailure('Partial', {
    operationId: d.operationId,
    epoch: d.epoch,
    sqlFence: d.sqlFence,
    phase: d.phase,
    sqliteCode: d.sqliteCode,
    sqliteExtendedCode: d.sqliteExtendedCode,
    safeCause: d.safeCause,
  }));
}

function preparationFailure(operation: string, cause: unknown): E {
  if (!(cause instanceof DeletionSqlError))
    throw cause;
  if (cause.kind === 'Domain') {
    if (!(cause.original instanceof E))
      throw cause.original;
    return cause.original;
  }
  const safe = SafeDatabaseError.sql('delete-workspace-read', cause.original);
  return new E(new CatalogDataFailure('Unavailable', {
    operationId: operation,
    epoch: null,
    sqlFence: null,
    phase: 'delete-workspace-read',
    sqliteCode: safe.sqliteCode,
    sqliteExtendedCode: safe.sqliteExtendedCode,
    safeCause: 'delete_workspace_read_unavailable',
  }));
}

export function domainOr(cause: unknown): E {
  if (!(cause instanceof DeletionSqlError))
    throw cause;
  if (cause.kind === 'Domain') {
    if (!(cause.original instanceof E))
      throw cause.original;
    return cause.original;
  }
  return new E(new CatalogError('Unavailable'));
}

export async function deleteInEpoch(owner: SqliteConversationCatalog, request: Request, expected: string): Promise<Receipt> {
  validateConversationDeletionRequest(request);
  await checkDeletionEpoch(owner, request.request_id, expected);
  return deleteOwned(owner, request);
}

export async function deleteOwned(owner: SqliteConversationCatalog, request: Request): Promise<Receipt> {
  validateConversationDeletionRequest(request);
  if (await replayDeletion(owner, request))
    return receipt(request);
  let prepared;
  try {
    prepared = await prepareDeletion(owner, request);
  } catch (cause) {
    if (await replayDeletion(owner, request))
      return receipt(request);
    throw cause;
  }
  try {
    try {
      await owner.workerRetention.spawn(() => owner.connection.deleteConversation(prepared));
    } catch (cause) {
      if (cause instanceof DeletionFailure)
        throw failure(cause);
      throw mutationFailure(workerFailure(request.request_id, true, 'delete-worker', 'delete_worker_result_unknown'));
    }
    return receipt(request);
  } finally {
    await prepared[Symbol.asyncDispose]();
  }
}

export async function deletionStatus(owner: SqliteConversationCatalog, request: Request) {
  validateConversationDeletionRequest(request);
  return status(request.conversation_id, await runWorker(owner, request.request_id, false, 'delete-status-worker', 'delete_status_worker_failed', () => owner.connection.deletionStatus(request)));
}

export async function collectDeletedWorkspaces(owner: SqliteConversationCatalog): Promise<void> {
  let guard;
  try {
    guard = await owner.connection.lock();
  } catch {
    throw new E(new CatalogError('Unavailable'));
  }
  let rows;
  try {
    rows = await guard.raw.all('select g.operation_id,g.conversation_id,g.turn_id,g.resource_id,g.lease_id from agent_deleted_workspace_gc g where exists(select 1 from agent_conversation_deletions d where d.request_id=g.operation_id and d.conversation_id=g.conversation_id) and not exists(select 1 from agent_conversations c where c.id=g.conversation_id) order by g.operation_id,g.lease_id');
  } catch {
    throw new E(new CatalogError('Unavailable'));
  } finally {
    await guard.close();
  }
  if (rows.length === 0)
    return;
  if (process.platform === 'win32' || owner.workspaceDirectory === null) {
    throw new E(new CatalogError('Unavailable'));
  }
  let root, store;
  try {
    root = await realpath(owner.workspaceDirectory);
    store = await WorkspaceStore.open(root, () => { });
  } catch {
    throw new E(new CatalogError('Unavailable'));
  }
  try {
    for (const row of rows) {
      const parse = (value: unknown) => {
        try {
          return stringifyUuid(parseUuid(String(value)));
        } catch {
          throw new E(new CatalogError('Corrupt'));
        }
      };
      const directoryKind = owner.contextSources()?.kinds().find(k => owner.contextSources()?.provider(k)?.directory !== undefined) ?? owner.sessionKinds()?.kinds().find(k => owner.sessionKinds()?.provider(k)?.workspaceBuild !== undefined) ?? 'workspace';
      const identity = {
        conversation_id: parse(row.conversation_id),
        turn_id: parse(row.turn_id),
        environment_id: `${directoryKind}:${row.resource_id}`,
        lease_id: parse(row.lease_id),
      };
      try {
        await store.discard(identity);
      } catch {
        continue;
      }
      try {
        await owner.connection.completeDeletedWorkspaceGc(parse(row.operation_id), identity.conversation_id, identity.lease_id);
      } catch (cause) {
        throw mutationFailure(mutationError(cause));
      }
    }
  } finally {
    await store.close();
  }
}

export async function pendingDeletedWorkspaceOperations(owner: SqliteConversationCatalog): Promise<Set<string>> {
  let guard;
  try {
    guard = await owner.connection.lock();
  } catch {
    throw new E(new CatalogError('Unavailable'));
  }
  try {
    let rows;
    try {
      rows = await guard.raw.all('select distinct operation_id from agent_deleted_workspace_gc');
    } catch {
      throw new E(new CatalogError('Unavailable'));
    }
    return new Set(rows.map(row => {
      try {
        return stringifyUuid(parseUuid(String(row.operation_id)));
      } catch {
        throw new E(new CatalogError('Corrupt'));
      }
    }));
  } finally {
    await guard.close();
  }
}

export async function publishDeletionBatch(owner: SqliteConversationCatalog, prepared: readonly PreparedDeletion[]): Promise<void> {
  const first = prepared[0];
  if (first === undefined)
    throw new E(new CatalogError('InvalidInput'));
  try {
    try {
      await owner.workerRetention.spawn(() => owner.connection.deleteConversationsBatch(prepared));
    } catch (cause) {
      if (cause instanceof DeletionFailure)
        throw failure(cause);
      throw mutationFailure(workerFailure(first.value.request_id, true, 'delete-batch-worker', 'delete_batch_result_unknown'));
    }
  } finally {
    for (const value of [...prepared].reverse())
      await value[Symbol.asyncDispose]();
  }
}

export async function checkDeletionEpoch(owner: SqliteConversationCatalog, operation: string, expected: string): Promise<void> {
  if (isNilUuid(operation) || isNilUuid(expected)) {
    throw new E(new CatalogError('InvalidInput'));
  }
  try {
    await runWorker(owner, operation, false, 'delete-epoch-worker', 'delete_epoch_worker_failed', () => owner.connection.checkDeletionEpoch(operation, expected));
  } catch (cause) {
    throw mutationFailure(cause);
  }
}

export async function replayDeletion(owner: SqliteConversationCatalog, request: Request): Promise<boolean> {
  try {
    return await owner.workerRetention.spawn(() => owner.connection.deletionReplay(request));
  } catch (cause) {
    if (cause instanceof DeletionFailure)
      throw failure(cause);
    throw mutationFailure(workerFailure(request.request_id, false, 'delete-replay-worker', 'delete_replay_worker_failed'));
  }
}

export function prepareDeletion(owner: SqliteConversationCatalog, request: Request): Promise<PreparedDeletion> {
  return prepareDeletionWithCleanup(owner, request, true);
}

export function prepareBatchDeletion(owner: SqliteConversationCatalog, request: Request): Promise<PreparedDeletion> {
  return prepareDeletionWithCleanup(owner, request, false);
}

async function prepareDeletionWithCleanup(owner: SqliteConversationCatalog, request: Request, cleanup: boolean): Promise<PreparedDeletion> {
  validateConversationDeletionRequest(request);
  const summary = await owner.read(request.conversation_id, request.binding);
  checkSummary(summary, request);
  let snapshot;
  try {
    snapshot = await owner.exportSnapshot(request.conversation_id);
  } catch (cause) {
    throw new E(new CatalogError(cause instanceof SnapshotExportError && cause.code === 'NotFound' ? 'NotFound' : cause instanceof SnapshotExportError && cause.code === 'TooLarge' ? 'TooLarge' : cause instanceof SnapshotExportError && cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable'));
  }
  if (snapshot.turns.some(turn => turn.outcome === null)) {
    throw new E(new CatalogError('Busy'));
  }
  if (snapshot.watermark !== request.expected_durable_count) {
    throw new E(new CatalogError('Conflict'));
  }
  try {
    return await owner.workerRetention.spawn(async () => {
      let guard;
      try {
        guard = await owner.connection.lock();
      } catch {
        throw mutationFailure(workerFailure(request.request_id, false, 'delete-workspace-read', 'delete_workspace_read_unavailable'));
      }
      try {
        let needed;
        try {
          needed = await Database.deletionCleanupNeeded(guard, request);
        } catch (cause) {
          throw failure(cause);
        }
        if (!needed) {
          return new PreparedDeletion(request, deletionRequestHash(request), [], false);
        }
        try {
          await publication.checkStateSql(guard.raw, request);
        } catch (cause) {
          throw preparationFailure(request.request_id, cause);
        }
        let rows;
        try {
          rows = await workspaces(guard.raw, request.conversation_id);
        } catch (cause) {
          throw preparationFailure(request.request_id, cause);
        }
        let held: WorkspaceLease[] = [];
        try {
          if (request.force && !cleanup) {
            if (process.platform === 'win32' && rows.length !== 0) {
              throw new E(new CatalogError('Unavailable'));
            }
            if (process.platform !== 'win32') {
              held = await holdWorkspaceFiles(rows, request, owner.workspaceDirectory);
            }
          }
          if (request.force && cleanup) {
            await purgeWorkspaceFiles(rows, request, owner.workspaceDirectory);
          }
          return new PreparedDeletion(request, deletionRequestHash(request), rows, request.force && cleanup && rows.length !== 0, held);
        } catch (cause) {
          for (const lease of held.reverse())
            await lease[Symbol.asyncDispose]();
          throw cause;
        }
      } finally {
        await guard.close();
      }
    });
  } catch (cause) {
    if (cause instanceof E)
      throw cause;
    throw workspaceFailure(request.request_id, 'ExternalUnknown', 'delete-workspace-worker', 'delete_workspace_result_unknown');
  }
}
