import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ArchiveConversation} from '@research-assistant/agent-core/conversation';
import type {ValidatedArchive} from '../../agent/repository/index.mts';
import {checkArchiveIn, archiveIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, sqlOperationStatus, unmanaged, admissionError} from './kernel.mts';
import {mutationError} from './rename.mts';
import * as receipts from './receipts.mts';
export function archiveIdentity(command: ArchiveConversation): ReceiptIdentity {
  try {command.validate();} catch (cause) {throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = encodeJsonValue({kind: 'agent.conversation.archive', version: 1n, operation_id: command.operationId,
    conversation_id: command.id, archived: command.archived, expected_watermark: command.expectedWatermark ?? null});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'validate', 'archive_encoding_failed'));}
  return {operationId: command.operationId, kind: 'agent.conversation.archive', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export async function archiveReplay(database: Database, command: ArchiveConversation): Promise<SqlImmediateReceipt | undefined> {
  const identity = archiveIdentity(command); const operation = command.operationId;
  const owner = database.owner; if (!owner) throw unmanaged(operation);
  let entered = false;
  try {return await owner.materializeGuard(async admission => {
    entered = true; const fence = admission.fence();
    return database.raw.run(async connection => {
      if (connection.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'archive-replay', 'sql_transaction_already_open'));}
      try {
        await receipts.checkState(connection, operation, fence, 'archive-replay');
        await receipts.checkCrossKind(connection, operation, fence, 'archive-replay');
        return await receipts.lookup(connection, identity, fence, 'archive-replay');
      } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
    });
  });} catch (cause) {
    if (entered) throw cause;
    const snapshot = await owner.inspect().catch(() => undefined);
    throw admissionError(operation, cause, snapshot ? {epoch: snapshot.accepted.epoch, position: snapshot.materialized} : undefined);
  }
}
export function archiveConversation(database: Database, prepared: ValidatedArchive) {
  const command = prepared.command(); const identity = archiveIdentity(command);
  return executeSql(database, command.operationId, async (transaction, fence) => {
    await receipts.checkState(transaction, identity.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, identity.operationId, fence, 'prepare');
    const saved = await receipts.lookup(transaction, identity, fence, 'prepare'); if (saved) return saved;
    try {await checkArchiveIn(transaction, command);} catch (cause) {throw mutationError(identity.operationId, fence, 'validate', cause);}
    let at: unknown;
    try {at = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value;}
    catch (cause) {throw receipts.storage(identity.operationId, fence, 'prepare', cause);}
    try {await archiveIn(transaction, command, at);} catch (cause) {throw mutationError(identity.operationId, fence, 'mutate', cause);}
    return receipts.insert(transaction, identity, fence);
  });
}
export function archiveStatus(database: Database, command: ArchiveConversation) {return sqlOperationStatus(database, archiveIdentity(command));}
