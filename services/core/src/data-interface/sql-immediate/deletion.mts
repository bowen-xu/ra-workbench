import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {createHash} from 'node:crypto';
import {CatalogError, ConversationDeletionError, validateConversationDeletionRequest} from '@research-assistant/agent-core/conversation';
import type {ConversationDeletionRequest} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DeletionSqlError, deleteIn, deletionReplaySql, deletionRequestHash} from '../../agent/repository/index.mts';
import type {PreparedDeletion} from '../../agent/repository/index.mts';
import type {Connection} from '../../storage/connection.mts';
import type {Database, DatabaseGuard} from '../database.mts';
import {uuidV5} from '../operation-identity.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateStatus} from './types.mts';
import {admissionError, executeSql, sqlOperationStatus, unmanaged} from './kernel.mts';
import {currentSqlFault} from './testing-faults.mts';
import {checkCatalogEpoch} from './epoch.mts';
import * as receipts from './receipts.mts';
export class DeletionFailure extends Error {
  constructor(readonly kind: 'Domain' | 'Storage' | 'CleanupComplete', readonly original: ConversationDeletionError | SqlImmediateFailure | SqlImmediateDiagnostic) {super('DELETION_' + kind.toUpperCase(), {cause: original});}
}
interface Control {domain?: ConversationDeletionError;}
export function identity(request: ConversationDeletionRequest): ReceiptIdentity {
  try {validateConversationDeletionRequest(request);} catch (cause) {if (!(cause instanceof CatalogError)) throw cause; throw new SqlImmediateFailure('Domain', cause);}
  return {operationId: request.request_id, kind: 'agent.conversation.delete', version: 1,
    fingerprint: createHash('sha256').update('agent.conversation.delete:1:' + deletionRequestHash(request)).digest()};
}
function deletionIdentity(request: ConversationDeletionRequest): ReceiptIdentity {
  try {return identity(request);} catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new DeletionFailure('Storage', cause);}
}
function storageFailure(cause: unknown): never {
  if (!(cause instanceof SqlImmediateFailure)) throw cause;
  throw new DeletionFailure('Storage', cause);
}
function isControlSignal(cause: unknown): cause is SqlImmediateFailure {
  return cause instanceof SqlImmediateFailure && cause.kind === 'Domain'
    && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput';
}
async function raw<Value>(result: Promise<Value>, operation: string, fence: ReadFence, phase: string, control: Control): Promise<Value> {
  try {return await result;} catch (cause) {
    if (!(cause instanceof DeletionSqlError)) throw cause;
    if (cause.kind === 'Sql') throw receipts.storage(operation, fence, phase, cause.original);
    const domain = cause.original;
    if (!(domain instanceof ConversationDeletionError)) throw domain;
    if (domain.kind === 'Catalog' && domain.cause instanceof CatalogError && domain.cause.code === 'Corrupt') throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, phase, 'delete_state_corrupt'));
    control.domain = domain; throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  }
}
export async function completeDeletedWorkspaceGc(database: Database, original: string, conversation: string, lease: string): Promise<void> {
  const operation = uuidV5(original, Buffer.from('workspace-gc:' + conversation + ':' + lease));
  const intent: ReceiptIdentity = {operationId: operation, kind: 'agent.workspace.gc.complete', version: 1,
    fingerprint: createHash('sha256').update(original + ':' + conversation + ':' + lease).digest()};
  await executeSql(database, operation, async (transaction, fence) => {
    await receipts.checkState(transaction, operation, fence, 'workspace-gc'); await receipts.checkCrossKind(transaction, operation, fence, 'workspace-gc');
    const saved = await receipts.lookup(transaction, intent, fence, 'workspace-gc'); if (saved) return saved;
    let removed;
    try {removed = await transaction.run('delete from agent_deleted_workspace_gc where operation_id=?1 and conversation_id=?2 and lease_id=?3 and exists(select 1 from agent_conversation_deletions d where d.request_id=?1 and d.conversation_id=?2) and not exists(select 1 from agent_conversations c where c.id=?2)', original, conversation, lease);}
    catch (cause) {throw receipts.storage(operation, fence, 'workspace-gc', cause);}
    if (removed.changes !== 1) throw new SqlImmediateFailure('Domain', new CatalogError('Conflict'));
    return receipts.insert(transaction, intent, fence);
  });
}
export async function deleteConversationsBatch(database: Database, prepared: readonly PreparedDeletion[]): Promise<void> {
  const first = prepared[0]; if (!first) throw new DeletionFailure('Domain', new ConversationDeletionError(new CatalogError('InvalidInput')));
  const control: Control = {};
  try {await executeSql(database, first.request().request_id, async (transaction, fence) => {
    let last;
    for (const item of prepared) {
      const request = item.request(); const intent = identity(request); const operation = intent.operationId;
      await receipts.checkState(transaction, operation, fence, 'delete-batch'); await receipts.checkCrossKind(transaction, operation, fence, 'delete-batch');
      if (await receipts.lookup(transaction, intent, fence, 'delete-batch') || await raw(deletionReplaySql(transaction, request), operation, fence, 'delete-batch', control) !== null) {
        control.domain = new ConversationDeletionError(new CatalogError('Conflict')); throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
      }
      if (request.force) {
        try {await transaction.run('insert into agent_deleted_workspace_gc(operation_id,conversation_id,turn_id,manuscript_id,lease_id) select ?1,conversation_id,turn_id,manuscript_id,lease_id from agent_execution_workspaces where conversation_id=?2', operation, request.conversation_id);}
        catch (cause) {throw receipts.storage(operation, fence, 'delete-batch-workspace-queue', cause);}
      }
      await raw(deleteIn(transaction, item), operation, fence, 'delete-batch', control); last = await receipts.insert(transaction, intent, fence);
    }
    if (!last) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput')); return last;
  });} catch (cause) {
    if (isControlSignal(cause) && control.domain) throw new DeletionFailure('Domain', control.domain);
    storageFailure(cause);
  }
}
export function checkDeletionEpoch(database: Database, operation: string, expected: string): Promise<void> {return checkCatalogEpoch(database, operation, expected, 'delete-epoch');}
export async function deletionCleanupNeeded(guard: DatabaseGuard, request: ConversationDeletionRequest): Promise<boolean> {
  const intent = deletionIdentity(request); const operation = intent.operationId; const fence = guard.fence();
  if (!fence) throw new DeletionFailure('Storage', unmanaged(operation));
  const control: Control = {};
  try {
    await receipts.checkState(guard.raw, operation, fence, 'delete-cleanup-prepare'); await receipts.checkCrossKind(guard.raw, operation, fence, 'delete-cleanup-prepare');
    const managed = await receipts.lookup(guard.raw, intent, fence, 'delete-cleanup-prepare');
    const saved = await raw(deletionReplaySql(guard.raw, request), operation, fence, 'delete-cleanup-prepare', control) !== null;
    if (managed && !saved) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'delete-cleanup-prepare', 'delete_tombstone_missing'));
    return !saved;
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') guard.requireRecovery();
    if (isControlSignal(cause) && control.domain) throw new DeletionFailure('Domain', control.domain);
    storageFailure(cause);
  }
}
export async function deletionReplay(database: Database, request: ConversationDeletionRequest): Promise<boolean> {
  const intent = deletionIdentity(request); const operation = intent.operationId; const owner = database.owner;
  if (!owner) throw new DeletionFailure('Storage', unmanaged(operation));
  try {return await owner.inspectionGuard(async snapshot => database.raw.run(async connection => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (connection.inTransaction) throw new DeletionFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, cached, 'delete-replay', 'sql_transaction_already_open')));
    const fence = await receipts.statusFence(connection, operation, cached, snapshot.accepted.position); await receipts.checkCrossKind(connection, operation, fence, 'delete-replay');
    const managed = await receipts.lookup(connection, intent, fence, 'delete-replay'); const control: Control = {}; let saved: boolean;
    try {saved = await raw(deletionReplaySql(connection, request), operation, fence, 'delete-replay', control) !== null;}
    catch (cause) {if (isControlSignal(cause) && control.domain) throw new DeletionFailure('Domain', control.domain); throw cause;}
    if (managed && !saved) throw new DeletionFailure('Storage', new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'delete-replay', 'delete_tombstone_missing')));
    if (!saved && (snapshot.blocked || snapshot.closed)) throw new DeletionFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'delete-replay', snapshot.blocked ? 'owner_recovery_required' : 'owner_closed')));
    return saved;
  }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; throw new SqlImmediateFailure('Unavailable', diagnostic(operation, {epoch: snapshot.accepted.epoch, position: snapshot.materialized}, 'delete-replay-lock', 'sql_mutex_poisoned'));}));} catch (cause) {
    if (cause instanceof DataRuntimeError) throw new DeletionFailure('Storage', admissionError(operation, cause));
    storageFailure(cause);
  }
}
export async function deleteConversation(database: Database, prepared: PreparedDeletion): Promise<void> {
  const request = prepared.request(); const intent = deletionIdentity(request); const operation = intent.operationId;
  const control: Control = {}; let legacy = false; let publicationFence: ReadFence | undefined;
  try {await executeSql(database, operation, async (transaction, fence) => {
    publicationFence = fence;
    try {
    await receipts.checkState(transaction, operation, fence, 'delete'); await receipts.checkCrossKind(transaction, operation, fence, 'delete');
    const managed = await receipts.lookup(transaction, intent, fence, 'delete');
    const saved = await raw(deletionReplaySql(transaction, request), operation, fence, 'delete-publication', control) !== null;
    if (managed) {if (!saved) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'delete-replay', 'delete_tombstone_missing')); return managed;}
    if (saved) {legacy = true; throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
    await raw(deleteIn(transaction, prepared), operation, fence, 'delete-publication', control); return receipts.insert(transaction, intent, fence);
    } catch (cause) {
      // Original cfg(test) branch: a refusal or legacy replay must not hide failed rollback.
      if ((control.domain || legacy) && currentSqlFault().kind === 'rollback') await transaction.exec('rollback');
      throw cause;
    }
  });} catch (cause) {
    if (isControlSignal(cause)) {
      if (control.domain && prepared.cleanupComplete()) {
        if (!publicationFence) throw new Error('transaction body was entered');
        const error = control.domain;
        const reason = error.kind === 'NotArchived' ? 'delete_not_archived_after_workspace_cleanup'
          : error.kind === 'Catalog' && error.cause instanceof CatalogError && error.cause.code === 'Conflict' ? 'delete_conflict_after_workspace_cleanup'
          : error.kind === 'Catalog' && error.cause instanceof CatalogError && error.cause.code === 'NotFound' ? 'delete_not_found_after_workspace_cleanup' : 'delete_metadata_refused_after_workspace_cleanup';
        throw new DeletionFailure('CleanupComplete', diagnostic(operation, publicationFence, 'delete-publication', reason));
      }
      if (control.domain) throw new DeletionFailure('Domain', control.domain);
      if (legacy) return;
    }
    storageFailure(cause);
  }
}
export async function deletionStatus(database: Database, request: ConversationDeletionRequest): Promise<SqlImmediateStatus> {return sqlOperationStatus(database, identity(request));}
