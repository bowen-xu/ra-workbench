import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogError, ConversationBindingSerde, validateCreateBound, type CreateBoundConversation, type ConversationBinding} from '@research-assistant/agent-core/conversation';
import {checkCreateBoundTargetIn, checkCreateBoundIn, createBoundIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import {executeSql, sqlOperationStatus} from './kernel.mts';
import {mutationError} from './rename.mts';
import * as receipts from './receipts.mts';
const frozen = defineSerde<{kind: string; version: number; operation_id: string; conversation_id: string; binding: ConversationBinding}>({kind: 'struct', denyUnknown: false, fields: {
  kind: {shape: {kind: 'string'}}, version: {shape: {kind: 'u32'}}, operation_id: {shape: {kind: 'uuid'}},
  conversation_id: {shape: {kind: 'uuid'}}, binding: {shape: ConversationBindingSerde.shape},
}});
export function identity(command: CreateBoundConversation): ReceiptIdentity {
  if (command.operation_id === '00000000-0000-0000-0000-000000000000' || command.id === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operation_id, undefined, 'validate', 'invalid_create_bound_identity'));
  try {validateCreateBound(command);} catch (cause) {if (!(cause instanceof CatalogError)) throw cause; throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = frozen.encode({kind: 'agent.conversation.create_bound', version: 1, operation_id: command.operation_id,
    conversation_id: command.id, binding: command.binding});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operation_id, undefined, 'validate', 'create_bound_encoding_failed'));}
  return {operationId: command.operation_id, kind: 'agent.conversation.create_bound', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
/** `targetConfirmed` is whether the provider of the binding's kind confirmed the target
 * before this transaction; a kind a package provides is not Core's to look up. */
export async function createBoundConversation(database: Database, command: CreateBoundConversation, targetConfirmed = false) {
  const intent = identity(command);
  return executeSql(database, intent.operationId, async (transaction, fence) => {
    await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
    try {await checkCreateBoundTargetIn(transaction, command, targetConfirmed);} catch (cause) {throw mutationError(intent.operationId, fence, 'authorize', cause);}
    const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
    try {await checkCreateBoundIn(transaction, command, targetConfirmed);} catch (cause) {throw mutationError(intent.operationId, fence, 'validate', cause);}
    let at: string;
    try {const value = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value; if (typeof value !== 'string') throw new Error('invalid catalog clock'); at = value;}
    catch (cause) {throw receipts.storage(intent.operationId, fence, 'prepare', cause);}
    try {await createBoundIn(transaction, command, at, targetConfirmed);} catch (cause) {throw mutationError(intent.operationId, fence, 'mutate', cause);}
    return receipts.insert(transaction, intent, fence);
  });
}
export async function boundConversationCreationStatus(database: Database, command: CreateBoundConversation) {return sqlOperationStatus(database, identity(command));}
