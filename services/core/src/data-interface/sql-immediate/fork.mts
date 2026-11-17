import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ConversationForkRequest} from '@research-assistant/agent-core/conversation';
import {validateForkRequest, forkIn} from '../../agent/repository/index.mts';
import type {PreparedFork} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import {admissionError, executeSql, sqlOperationStatus, unmanaged} from './kernel.mts';
import {checkCatalogEpoch} from './epoch.mts';
import * as receipts from './receipts.mts';
export function identity(request: ConversationForkRequest): ReceiptIdentity {
  try {validateForkRequest(request);} catch (cause) {throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = encodeJsonValue({kind: 'agent.conversation.fork', version: 1n, child_id: request.childId,
    parent_id: request.parentId, through_turn_id: request.throughTurnId, binding: request.binding});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(request.childId, undefined, 'validate', 'fork_encoding_failed'));}
  return {operationId: request.childId, kind: 'agent.conversation.fork', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export function checkForkEpoch(database: Database, operationId: string, expected: string): Promise<void> {return checkCatalogEpoch(database, operationId, expected, 'fork-epoch');}
export async function forkReplay(database: Database, request: ConversationForkRequest) {
  const intent = identity(request); const owner = database.owner; if (!owner) throw unmanaged(intent.operationId);
  let entered = false;
  try {
    return await owner.materializeGuard(async admission => {
      entered = true; const fence = admission.fence(); const sql = await database.raw.acquire();
      try {
        if (sql.value.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(intent.operationId, fence, 'fork-replay', 'sql_transaction_already_open'));}
        try {
          await receipts.checkState(sql.value, intent.operationId, fence, 'fork-replay');
          await receipts.checkCrossKind(sql.value, intent.operationId, fence, 'fork-replay');
          return await receipts.lookup(sql.value, intent, fence, 'fork-replay');
        } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
      } finally {sql.release();}
    });
  } catch (cause) {
    if (entered) throw cause;
    const state = await owner.inspect().catch(() => undefined);
    throw admissionError(intent.operationId, cause, state ? {epoch: state.accepted.epoch, position: state.materialized} : undefined);
  }
}
export function forkConversation(database: Database, prepared: PreparedFork) {
  const intent = identity(prepared.request());
  return executeSql(database, intent.operationId, async (transaction, fence) => {
    await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
    const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
    try {await forkIn(transaction, prepared);} catch (cause) {
      if (typeof cause === 'object' && cause !== null && 'kind' in cause && cause.kind === 'Domain' && 'original' in cause) {
        if (typeof cause.original === 'object' && cause.original !== null && 'kind' in cause.original && cause.original.kind === 'Unavailable') throw new SqlImmediateFailure('Unavailable', diagnostic(intent.operationId, fence, 'fork-publication', 'fork_context_unavailable'));
        throw new SqlImmediateFailure('Domain', cause.original);
      }
      throw receipts.storage(intent.operationId, fence, 'fork-publication', cause);
    }
    return receipts.insert(transaction, intent, fence);
  });
}
export function forkStatus(database: Database, request: ConversationForkRequest) {return sqlOperationStatus(database, identity(request));}
