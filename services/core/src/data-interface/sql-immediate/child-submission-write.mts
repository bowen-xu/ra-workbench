import {rustTrim} from '../value-functions.mts';
import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError, type CreateBoundConversation, childSubmissionRequestId} from '@research-assistant/agent-core/conversation';
import type {ConversationBinding} from '@research-assistant/agent-core/conversation';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import * as repository from '../../agent/repository.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {uuidV5} from '../operation-identity.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import {executeSql} from './kernel.mts';
import * as receipts from './receipts.mts';
const KIND = 'agent.child.submission';
export class ChildSubmissionIntent {
  constructor(readonly parent: string, readonly child: string, readonly request: string,
    readonly binding: ConversationBinding, readonly input: SubmissionInput) {}
  operation(): string {return uuidV5(this.child, Buffer.from('agent.child.submission.persist:v1'));}
  identity(): ReceiptIdentity {
    const invalid = () => new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
    const nil = '00000000-0000-0000-0000-000000000000';
    try {this.input.validate();} catch {throw invalid();}
    if (this.parent === nil || this.child === nil || this.request !== childSubmissionRequestId(this.child)
      || !rustTrim(this.binding.resourceId) || [...this.binding.resourceId].length > 256 || this.binding.resourceId.includes('\0')) throw invalid();
    let bytes: Uint8Array;
    try {bytes = encodeJsonValue({kind: KIND, version: 1n, parent: this.parent, child: this.child, request: this.request,
      binding: {kind: this.binding.kind, resourceId: this.binding.resourceId}, input: decodeJsonValue(SubmissionInputSerde.encode(this.input))});}
    catch {throw invalid();}
    return {operationId: this.operation(), kind: KIND, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export interface ChildSubmissionPrepared {readonly record: SubmissionRecord; readonly replayed: boolean;}
function repositoryError(operation: string, fence: ReadFence, error: repository.SqlRepositoryError): SqlImmediateFailure {
  if (error.kind === 'Sql') return receipts.storage(operation, fence, 'child-submission-write', error.original);
  if (error.original.kind === 'NotFound') return new SqlImmediateFailure('Domain', new CatalogError('NotFound'));
  return new SqlImmediateFailure(error.original.kind, diagnostic(operation, fence, 'child-submission-write', 'child_submission_rejected'));
}
async function bound(tx: Connection, intent: ChildSubmissionIntent, fence: ReadFence): Promise<void> {
  const target = new CreateBoundConversation(intent.operation(), intent.child, intent.binding);
  try {await repository.checkCreateBoundTargetIn(tx, target);}
  catch (cause) {
    if (cause.kind === 'Sql') throw receipts.storage(intent.operation(), fence, 'child-submission-binding', cause.original);
    throw new SqlImmediateFailure('Conflict', diagnostic(intent.operation(), fence, 'child-submission-binding', 'child_submission_target_unavailable'));
  }
  for (const id of [intent.parent, intent.child]) {
    let found;
    try {found = await tx.get('select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind=?2 and b.resource_id=?3 and c.archived=0) as found', id, intent.binding.kind, intent.binding.resourceId);}
    catch (cause) {throw receipts.storage(intent.operation(), fence, 'child-submission-binding', cause);}
    if (found?.found !== 1) throw new SqlImmediateFailure('Conflict', diagnostic(intent.operation(), fence, 'child-submission-binding', 'child_submission_binding_changed'));
  }
}
export async function prepareChildSubmission(database: Database, intent: ChildSubmissionIntent): Promise<ChildSubmissionPrepared> {
  const identity = intent.identity(); let result: SubmissionRecord | undefined;
  const receipt = await executeSql(database, identity.operationId, async (tx, fence) => {
    await receipts.checkState(tx, identity.operationId, fence, 'child-submission-write');
    await receipts.checkCrossKind(tx, identity.operationId, fence, 'child-submission-write');
    let cleanup;
    try {cleanup = await tx.get('select exists(select 1 from agent_child_cleanup_intents where child_id=?1) as pending', intent.child);}
    catch (cause) {throw receipts.storage(identity.operationId, fence, 'child-submission-cleanup-check', cause);}
    if (cleanup?.pending === 1) throw new SqlImmediateFailure('Conflict', diagnostic(identity.operationId, fence, 'child-submission-cleanup-check', 'child_cleanup_already_prepared'));
    const prior = await receipts.lookup(tx, identity, fence, 'child-submission-write'); await bound(tx, intent, fence);
    let existing;
    try {existing = await submissions.readSql(tx, intent.child, intent.request);} catch (cause) {throw repositoryError(identity.operationId, fence, cause);}
    if (prior) {
      if (!existing || !Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(SubmissionInputSerde.encode(existing.input)))).equals(Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(SubmissionInputSerde.encode(intent.input)))))) throw new SqlImmediateFailure('Corrupt', diagnostic(identity.operationId, fence, 'child-submission-write', 'child_submission_receipt_mismatch'));
      result = existing; return prior;
    }
    if (existing) throw new SqlImmediateFailure('Conflict', diagnostic(identity.operationId, fence, 'child-submission-write', 'legacy_child_submission_without_receipt'));
    try {result = await submissions.insertInSql(tx, intent.child, intent.request, intent.input);} catch (cause) {throw repositoryError(identity.operationId, fence, cause);}
    return receipts.insert(tx, identity, fence);
  });
  if (!result) throw new SqlImmediateFailure('Corrupt', diagnostic(identity.operationId, receipt.sqlFence, 'child-submission-write', 'child_submission_result_missing'));
  return {record: result, replayed: receipt.replayed};
}
