// Original drafts/recovery.rs. Failed publication rechecks receipts before retaining the exact staged draft and safe recovery issue.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import {Error, encode} from '../index.mts';
import {ValidationIssueSerde, type WriteDraft, type Draft, type WriteResult} from '../model.mts';
import {queryOutcome, saveOperation} from '../drafts.mts';
import * as repository from '../repository.mts';
import * as transaction from './transaction.mts';
import {execute} from '../sql-values.mts';
import {SQL} from '../original-sql.mts';
const IssuesSerde = defineSerde({kind: 'array', item: {kind: 'ref', resolve: () => ValidationIssueSerde.shape}});
export async function recover<P>(db: Connection, input: WriteDraft, fingerprint: string, staged: Draft, error: globalThis.Error, explicit: boolean): Promise<WriteResult> {
  let outcome; try {outcome = await queryOutcome(db, input.requestId);} catch (cause) {throw transaction.before<P>(cause, 'receipt');} if (outcome !== null) return outcome;
  let draft; try {draft = await repository.getDraft(db, input.resourceId, input.conversationId);} catch (cause) {throw transaction.before<P>(cause, 'read');}
  if (draft === null) throw transaction.before<P>(Error.fromDatabase(error), 'read'); if (draft.id !== staged.id || draft.revision !== staged.revision) throw transaction.before<P>(new Error('Conflict'), 'read');
  draft.errors = [{path: '$', code: 'storage_error', message: '正式保存失败；已提交的草稿保留，可重试写入'}];
  let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw transaction.before<P>(cause, 'begin');}
  try {
    let result: Outcome<readonly [WriteResult, boolean], Flow<Error, P>>;
    try {await execute(db, SQL['drafts/recovery.rs']![0]!, [draft.id, draft.revision, encode(draft.errors, IssuesSerde)]); const resource = await repository.get(db, input.resourceId); resource.draft = structuredClone(draft); const value: WriteResult = {status: 'invalid', resource, draft: structuredClone(draft), errors: draft.errors, receipt: null, validationOrigin: null}; await saveOperation(db, input, fingerprint, value); result = {ok: true, value: [value, true]};} catch (cause) {result = {ok: false, error: transaction.flow<P>(cause)};}
    return transaction.confirm(db, await transaction.settle(tx, result, 'write', explicit), explicit);
  } finally {await tx[Symbol.asyncDispose]();}
}
