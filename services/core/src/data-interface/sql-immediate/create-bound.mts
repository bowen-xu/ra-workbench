import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import {checkCreateBoundTargetIn, checkCreateBoundIn, createBoundIn} from '../../agent/repository/index.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import {executeSql, sqlOperationStatus} from './kernel.mts';
import {mutationError} from './rename.mts';
import * as receipts from './receipts.mts';
export function identity(command: CreateBoundConversation): ReceiptIdentity {
  if (command.operationId === '00000000-0000-0000-0000-000000000000' || command.id === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'validate', 'invalid_create_bound_identity'));
  try {command.validate();} catch (cause) {throw new SqlImmediateFailure('Domain', cause);}
  let bytes: Uint8Array;
  try {bytes = encodeJsonValue({kind: 'agent.conversation.create_bound', version: 1n, operation_id: command.operationId,
    conversation_id: command.id, binding: command.binding});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.operationId, undefined, 'validate', 'create_bound_encoding_failed'));}
  return {operationId: command.operationId, kind: 'agent.conversation.create_bound', version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export function createBoundConversation(database: Database, command: CreateBoundConversation) {
  const intent = identity(command);
  return executeSql(database, intent.operationId, async (transaction, fence) => {
    await receipts.checkState(transaction, intent.operationId, fence, 'prepare');
    await receipts.checkCrossKind(transaction, intent.operationId, fence, 'prepare');
    try {await checkCreateBoundTargetIn(transaction, command);} catch (cause) {throw mutationError(intent.operationId, fence, 'authorize', cause);}
    const saved = await receipts.lookup(transaction, intent, fence, 'prepare'); if (saved) return saved;
    try {await checkCreateBoundIn(transaction, command);} catch (cause) {throw mutationError(intent.operationId, fence, 'validate', cause);}
    let at: unknown;
    try {at = (await transaction.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value"))?.value;}
    catch (cause) {throw receipts.storage(intent.operationId, fence, 'prepare', cause);}
    try {await createBoundIn(transaction, command, at);} catch (cause) {throw mutationError(intent.operationId, fence, 'mutate', cause);}
    return receipts.insert(transaction, intent, fence);
  });
}
export function boundConversationCreationStatus(database: Database, command: CreateBoundConversation) {return sqlOperationStatus(database, identity(command));}
