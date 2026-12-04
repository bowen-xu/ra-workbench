import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogError, ConversationBindingSerde} from '@research-assistant/agent-core/conversation';
import type {ConversationForkRequest} from '@research-assistant/agent-core/conversation';
import {validateForkRequest, forkIn} from '../../agent/repository/index.mts';
import type {PreparedFork} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, SqlMutationError, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {admissionError, executeSql, sqlOperationStatus, unmanaged} from './kernel.mts';
import {checkCatalogEpoch} from './epoch.mts';
import * as receipts from './receipts.mts';
const forkFingerprint = defineSerde<ConversationForkRequest & {kind: string; version: number}>({
  kind: 'struct', denyUnknown: false, fields: {
    kind: {shape: {kind: 'string'}}, version: {shape: {kind: 'u32'}},
    child_id: {shape: {kind: 'uuid'}}, parent_id: {shape: {kind: 'uuid'}}, through_turn_id: {shape: {kind: 'uuid'}},
    binding: {shape: ConversationBindingSerde.shape},
  },
});
export function identity(request: ConversationForkRequest): ReceiptIdentity {
  try {validateForkRequest(request);} catch (cause) {if (!(cause instanceof CatalogError)) throw cause; throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = forkFingerprint.encode({...request, kind: 'agent.conversation.fork', version: 1});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(request.child_id, undefined, 'validate', 'fork_encoding_failed'));}
  return {operationId: request.child_id, kind: 'agent.conversation.fork', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export function checkForkEpoch(database: Database, operationId: string, expected: string): Promise<void> {return checkCatalogEpoch(database, operationId, expected, 'fork-epoch');}
export async function forkReplay(database: Database, request: ConversationForkRequest): Promise<SqlImmediateReceipt | null> {
  const intent = identity(request); const owner = database.owner; if (!owner) throw unmanaged(intent.operationId);
  let entered = false;
  try {
    return await owner.materializeGuard(async admission => {
      entered = true; const fence = admission.fence(); const sql = await database.raw.acquire().catch(cause => {
        admission.block();
        if (!(cause instanceof MutexPoisonedError)) throw cause;
        throw new SqlImmediateFailure('RecoveryRequired', diagnostic(intent.operationId, fence, 'fork-replay-lock', 'sql_mutex_poisoned'));
      });
      try {
        if (sql.value.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(intent.operationId, fence, 'fork-replay', 'sql_transaction_already_open'));}
        try {
          await receipts.checkState(sql.value, intent.operationId, fence, 'fork-replay');
          await receipts.checkCrossKind(sql.value, intent.operationId, fence, 'fork-replay');
          return await receipts.lookup(sql.value, intent, fence, 'fork-replay') ?? null;
        } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
      } finally {sql.release();}
    });
  } catch (cause) {
    if (entered) throw cause;
    const state = await owner.inspect().catch(() => undefined);
    throw admissionError(intent.operationId, cause, state ? {epoch: state.accepted.epoch, position: state.materialized} : undefined);
  }
}
/** `targetConfirmed`: whether the provider of the binding's kind confirmed the target before the transaction; a kind a package provides is not Core's to look up. */
export async function forkConversation(database: Database, prepared: PreparedFork, targetConfirmed = false) {
  const intent = identity(prepared.request());
  return executeSql(database, intent.operationId, async (transaction, fence) => {
    await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
    const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
    try {await forkIn(transaction, prepared, targetConfirmed);} catch (cause) {
      if (!(cause instanceof SqlMutationError)) throw cause;
      if (cause.kind === 'Domain') {
        if (!(cause.original instanceof CatalogError)) throw cause.original;
        if (cause.original.code === 'Unavailable') throw new SqlImmediateFailure('Unavailable', diagnostic(intent.operationId, fence, 'fork-publication', 'fork_context_unavailable'));
        throw new SqlImmediateFailure('Domain', cause.original);
      }
      throw receipts.storage(intent.operationId, fence, 'fork-publication', cause.original);
    }
    return receipts.insert(transaction, intent, fence);
  });
}
export async function forkStatus(database: Database, request: ConversationForkRequest) {return sqlOperationStatus(database, identity(request));}
