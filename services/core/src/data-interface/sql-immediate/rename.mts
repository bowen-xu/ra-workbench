import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogError, validateRename, type RenameConversation} from '@research-assistant/agent-core/conversation';
import {checkRenameIn, renameIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import type {ReadFence} from '@research-assistant/data-runtime';
import {SqlImmediateDiagnostic, SqlImmediateFailure, SqlMutationError} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, sqlOperationStatus} from './kernel.mts';
import * as receipts from './receipts.mts';

const frozen = defineSerde<{kind: string; version: number; operation_id: string; conversation_id: string; expected_title: string; title: string}>({kind: 'struct', denyUnknown: false, fields: {
  kind: {shape: {kind: 'string'}}, version: {shape: {kind: 'u32'}}, operation_id: {shape: {kind: 'uuid'}},
  conversation_id: {shape: {kind: 'uuid'}}, expected_title: {shape: {kind: 'string'}}, title: {shape: {kind: 'string'}},
}});
export function identity(command: RenameConversation): ReceiptIdentity {
  if (command.operation_id === '00000000-0000-0000-0000-000000000000' || command.id === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operation_id, undefined, 'validate', 'invalid_rename_identity'));
  try {validateRename(command);} catch (cause) {if (!(cause instanceof CatalogError)) throw cause; throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = frozen.encode({kind: 'agent.conversation.rename', version: 1, operation_id: command.operation_id,
    conversation_id: command.id, expected_title: command.expected_title, title: command.title});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operation_id, undefined, 'validate', 'rename_encoding_failed'));}
  return {operationId: command.operation_id, kind: 'agent.conversation.rename', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export async function renameConversation(database: Database, command: RenameConversation) {
  const intent = identity(command); return executeSql(database, command.operation_id, (tx, fence) => register(tx, command, intent, fence));
}
export async function renameStatus(database: Database, command: RenameConversation) {return sqlOperationStatus(database, identity(command));}
export async function register(transaction: Connection, command: RenameConversation, intent: ReceiptIdentity, fence: ReadFence): Promise<SqlImmediateReceipt> {
  await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
  await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
  const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
  try {await checkRenameIn(transaction, command);} catch (cause) {throw mutationError(intent.operationId, fence, 'validate', cause);}
  let at: string;
  try {const value = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value; if (typeof value !== 'string') throw new Error('invalid catalog clock'); at = value;}
  catch (cause) {throw receipts.storage(intent.operationId, fence, 'prepare', cause);}
  try {await renameIn(transaction, command, at);} catch (cause) {throw mutationError(intent.operationId, fence, 'mutate', cause);}
  return receipts.insert(transaction, intent, fence);
}
export function mutationError(operationId: string, fence: ReadFence, phase: string, error: unknown): SqlImmediateFailure {
  if (!(error instanceof SqlMutationError)) throw error;
  if (error.kind === 'Sql') return receipts.storage(operationId, fence, phase, error.original);
  if (!(error.original instanceof CatalogError)) throw error.original;
  return new SqlImmediateFailure('Domain', error.original);
}
