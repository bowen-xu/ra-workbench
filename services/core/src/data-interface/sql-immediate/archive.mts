import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogError, validateArchive, type ArchiveConversation} from '@research-assistant/agent-core/conversation';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import type {ValidatedArchive} from '../../agent/repository/index.mts';
import {checkArchiveIn, archiveIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, sqlOperationStatus, unmanaged, admissionError} from './kernel.mts';
import {mutationError} from './rename.mts';
import * as receipts from './receipts.mts';
const frozen = defineSerde<{kind: string; version: number; operation_id: string; conversation_id: string; archived: boolean; expected_watermark: bigint | null}>({kind: 'struct', denyUnknown: false, fields: {
  kind: {shape: {kind: 'string'}}, version: {shape: {kind: 'u32'}}, operation_id: {shape: {kind: 'uuid'}},
  conversation_id: {shape: {kind: 'uuid'}}, archived: {shape: {kind: 'bool'}}, expected_watermark: {shape: {kind: 'option', item: {kind: 'u64'}}},
}});
export function archiveIdentity(command: ArchiveConversation): ReceiptIdentity {
  try {validateArchive(command);} catch (cause) {if (!(cause instanceof CatalogError)) throw cause; throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = frozen.encode({kind: 'agent.conversation.archive', version: 1, operation_id: command.operation_id,
    conversation_id: command.id, archived: command.archived, expected_watermark: command.expected_watermark});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operation_id, undefined, 'validate', 'archive_encoding_failed'));}
  return {operationId: command.operation_id, kind: 'agent.conversation.archive', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export async function archiveReplay(database: Database, command: ArchiveConversation): Promise<SqlImmediateReceipt | null> {
  const identity = archiveIdentity(command); const operation = command.operation_id;
  const owner = database.owner; if (!owner) throw unmanaged(operation);
  let entered = false;
  try {return await owner.materializeGuard(async admission => {
    entered = true; const fence = admission.fence();
    return database.raw.run(async connection => {
      if (connection.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'archive-replay', 'sql_transaction_already_open'));}
      try {
        await receipts.checkState(connection, operation, fence, 'archive-replay');
        await receipts.checkCrossKind(connection, operation, fence, 'archive-replay');
        return await receipts.lookup(connection, identity, fence, 'archive-replay') ?? null;
      } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
    }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'archive-replay-lock', 'sql_mutex_poisoned'));});
  });} catch (cause) {
    if (entered || !(cause instanceof DataRuntimeError)) throw cause;
    const snapshot = await owner.inspect().catch(() => undefined);
    throw admissionError(operation, cause, snapshot ? {epoch: snapshot.accepted.epoch, position: snapshot.materialized} : undefined);
  }
}
export async function archiveConversation(database: Database, prepared: ValidatedArchive) {
  const command = prepared.command(); const identity = archiveIdentity(command);
  return executeSql(database, command.operation_id, async (transaction, fence) => {
    await receipts.checkState(transaction, identity.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, identity.operationId, fence, 'prepare');
    const saved = await receipts.lookup(transaction, identity, fence, 'prepare'); if (saved) return saved;
    try {await checkArchiveIn(transaction, command);} catch (cause) {throw mutationError(identity.operationId, fence, 'validate', cause);}
    let at: string;
    try {const value = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value; if (typeof value !== 'string') throw new Error('invalid catalog clock'); at = value;}
    catch (cause) {throw receipts.storage(identity.operationId, fence, 'prepare', cause);}
    try {await archiveIn(transaction, command, at);} catch (cause) {throw mutationError(identity.operationId, fence, 'mutate', cause);}
    return receipts.insert(transaction, identity, fence);
  });
}
export async function archiveStatus(database: Database, command: ArchiveConversation) {return sqlOperationStatus(database, archiveIdentity(command));}
