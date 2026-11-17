import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RenameConversation} from '@research-assistant/agent-core/conversation';
import {checkRenameIn, renameIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import type {ReadFence} from '@research-assistant/data-runtime';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, sqlOperationStatus} from './kernel.mts';
import * as receipts from './receipts.mts';

export function identity(command: RenameConversation): ReceiptIdentity {
  if (command.operationId === '00000000-0000-0000-0000-000000000000' || command.id === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'validate', 'invalid_rename_identity'));
  try {command.validate();} catch (cause) {throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = encodeJsonValue({kind: 'agent.conversation.rename', version: 1n, operation_id: command.operationId,
    conversation_id: command.id, expected_title: command.expectedTitle, title: command.title});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'validate', 'rename_encoding_failed'));}
  return {operationId: command.operationId, kind: 'agent.conversation.rename', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export function renameConversation(database: Database, command: RenameConversation) {
  const intent = identity(command); return executeSql(database, command.operationId, (tx, fence) => register(tx, command, intent, fence));
}
export function renameStatus(database: Database, command: RenameConversation) {return sqlOperationStatus(database, identity(command));}
export async function register(transaction: Connection, command: RenameConversation, intent: ReceiptIdentity, fence: ReadFence): Promise<SqlImmediateReceipt> {
  await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
  await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
  const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
  try {await checkRenameIn(transaction, command);} catch (cause) {throw mutationError(intent.operationId, fence, 'validate', cause);}
  let at: unknown;
  try {at = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value;}
  catch (cause) {throw receipts.storage(intent.operationId, fence, 'prepare', cause);}
  try {await renameIn(transaction, command, at);} catch (cause) {throw mutationError(intent.operationId, fence, 'mutate', cause);}
  return receipts.insert(transaction, intent, fence);
}
export function mutationError(operationId: string, fence: ReadFence, phase: string, error: unknown): SqlImmediateFailure {
  if (typeof error === 'object' && error !== null && 'kind' in error && error.kind === 'Domain' && 'cause' in error) return new SqlImmediateFailure('Domain', error.cause);
  return receipts.storage(operationId, fence, phase, error);
}
