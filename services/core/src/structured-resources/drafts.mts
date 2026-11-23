// Original drafts.rs. Durable raw draft, validation, formal publication and exact idempotent operation receipts retain one owner.
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, type HbsSources, type Outcome} from '../hbs-storage/boundary.mts';
import {Error, decode, encode, encodeOption, hash} from './index.mts';
import {PatchDraftSerde, WriteDraftSerde, WriteResultSerde, ValidationIssueSerde, type WriteDraft, type WriteResult, type PatchDraft, type Receipt, type ValidationIssue, type ValidationOrigin} from './model.mts';
import * as content from './content.mts';
import * as repository from './repository.mts';
import * as validation from './validation.mts';
import * as writeAhead from './write-ahead.mts';
import * as legacyGuard from './legacy-guard.mts';
import * as transaction from './drafts/transaction.mts';
import {recover} from './drafts/recovery.mts';
import {SQL} from './original-sql.mts';
import {required, optional, execute as sqlExecute, text, optionalText, integer} from './sql-values.mts';
import {field, sorted, string} from './json-values.mts';
const IssuesSerde = defineSerde<ValidationIssue[]>({kind: 'array', item: {kind: 'ref', resolve: () => ValidationIssueSerde.shape}});
export function write(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: WriteDraft): Promise<WriteResult> {return execute(policy, reading, db, input, null);}
export function writeWith<P>(sources: HbsSources<P>, db: Connection, input: WriteDraft): Promise<WriteResult> {return executeWith(sources, db, input, null);}
async function execute(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: WriteDraft, identity: string | null): Promise<WriteResult> {try {return await executeWith(new StaticHbsSources(policy, reading), db, input, identity);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) {const source=cause.failure.failure.cause;if (source.kind==='sourceDatabase') {const database=Object.assign(new globalThis.Error(source.error.toString()), source.error.sqliteExtendedCode===null?{}:{errno:source.error.sqliteExtendedCode});throw new Error('Database',database);}throw cause.intoStatic();} throw cause;}}
async function executeWith<P>(sources: HbsSources<P>, db: Connection, input: WriteDraft, identity: string | null): Promise<WriteResult> {
  const explicit = sources.explicitSettlement(); let encoded; try {encoded = encode(input, WriteDraftSerde);} catch (cause) {throw transaction.before<P>(cause, 'receipt');} const fingerprint = identity ?? hash(encoded);
  let prior; try {prior = await operation(db, input.requestId, fingerprint);} catch (cause) {throw transaction.before<P>(cause, 'receipt');} if (prior !== null) return prior;
  let staged; if (explicit) staged = await writeAhead.stageWith<P>(db, input, fingerprint, true); else {try {staged = await writeAhead.stage(db, input, fingerprint);} catch (cause) {throw transaction.before<P>(cause, 'write');}}
  let resource; try {resource = await repository.get(db, input.resourceId);} catch (cause) {throw transaction.before<P>(cause, 'read');}
  let source; try {source = await required(db, SQL['drafts.rs']![0]!, [staged.id, staged.revision], row => optionalText(row, 0));} catch (cause) {throw transaction.before<P>(cause, 'source-read');}
  let checked: Outcome<JsonValue, Flow<ValidationIssue[], P>>; try {checked = {ok: true, value: await validation.validateWriteWith(sources, db, resource, input.content, source, input.editorKind === 'human')};} catch (cause) {if (!(cause instanceof Flow)) throw cause; checked = {ok: false, error: cause};}
  input = {...input, expectedDraftRevision: staged.revision};
  try {return await executeInner(db, structuredClone(input), fingerprint, checked, explicit);} catch (cause) {
    if (cause instanceof BoundaryError && cause.kind === 'failure' && cause.failure.failure.error.kind === 'Database' && (!explicit || cause.failure.outcome !== 'unknown' && !db.inTransaction)) return recover(db, input, fingerprint, staged, cause.failure.failure.error.databaseError!, explicit);
    throw cause;
  }
}
async function executeInner<P>(db: Connection, input: WriteDraft, identity: string | null, checked: Outcome<JsonValue, Flow<ValidationIssue[], P>>, explicit: boolean): Promise<WriteResult> {
  if (rustTrim(input.requestId) === '' || Buffer.byteLength(input.requestId) > 200 || Buffer.byteLength(input.content) > 8 * 1024 * 1024 || !['human', 'agent', 'migration'].includes(input.editorKind)) throw transaction.before<P>(new Error('Invalid', '写入请求身份、来源或容量无效'), 'execution');
  let encoded; try {encoded = encode(input, WriteDraftSerde);} catch (cause) {throw transaction.before<P>(cause, 'receipt');} const requestHash = identity ?? hash(encoded);
  let tx; try {tx = await OwnedTransaction.beginImmediate(db);} catch (cause) {throw transaction.before<P>(cause, 'begin');} let phase = 'read';
  try {
    let result: Outcome<readonly [WriteResult, boolean], Flow<Error, P>>;
    try {result = {ok: true, value: await publish()};} catch (cause) {result = {ok: false, error: transaction.flow<P>(cause)};}
    return transaction.confirm(db, await transaction.settle(tx, result, phase, explicit), explicit);
  } finally {await tx[Symbol.asyncDispose]();}
  async function publish(): Promise<readonly [WriteResult, boolean]> {
    const prior = await operation(db, input.requestId, requestHash); if (prior !== null) return [prior, false];
    const savedReceipt = await receipt(db, input.requestId, requestHash);
    if (savedReceipt !== null) return [{status: 'applied', resource: await repository.get(db, savedReceipt.resourceId), draft: null, errors: [], receipt: savedReceipt, validationOrigin: null}, false];
    const resource = await repository.get(db, input.resourceId), old = await repository.getDraft(db, resource.id, input.conversationId); if (old === null || old.content !== input.content) throw new Error('Conflict'); const draft = old; draft.errors = [];
    let legacyRequired = false; if (resource.paperId !== null) {try {await legacyGuard.requireLegacyImported(db, resource.paperId);} catch (cause) {if (cause instanceof Error && cause.kind === 'LegacyImportRequired') legacyRequired = true; else throw cause;}}
    phase = 'validation'; let validationOrigin: ValidationOrigin | null = null, status: string, value: JsonOption;
    if (legacyRequired) {draft.errors = [{path: '$', code: 'legacy_import_required', message: new Error('LegacyImportRequired').message}]; status = 'invalid'; value = null;}
    else if (resource.revision !== input.expectedRevision) {draft.errors = [{path: '$', code: 'revision_conflict', message: `正式内容已更新到版本${resource.revision}；草稿已保留`}]; status = 'conflict'; value = null;}
    else if (checked.ok) {status = 'applied'; value = {some: checked.value};}
    else {
      if (checked.error.kind === 'need') throw Flow.need<Error, P>(checked.error.need);
      const failure = checked.error.failure;
      if (explicit && failure.cause.kind !== 'original' && failure.cause.kind !== 'nativeRejection') throw Flow.fail(failure.mapError(issues => new Error('Invalid', issues.map(issue => issue.message).join('；'))));
      if (failure.cause.kind === 'nativeRejection') validationOrigin = {requestId: input.requestId, packageKey: failure.cause.origin.packageKey, instanceId: failure.cause.origin.instanceId, nativeRequestId: failure.cause.origin.nativeRequestId};
      draft.errors = failure.error; status = 'invalid'; value = null;
    }
    phase = 'write'; await sqlExecute(db, SQL['drafts.rs']![1]!, [draft.id, draft.revision, encode(draft.errors, IssuesSerde)]);
    if (status !== 'applied') {resource.draft = structuredClone(draft); const result: WriteResult = {status, errors: structuredClone(draft.errors), resource, draft, receipt: null, validationOrigin}; await saveOperation(db, input, requestHash, result); return [result, true];}
    if (resource.paperId !== null) await legacyGuard.markNoLegacy(db, resource.paperId);
    const published = resource, previousContent = structuredClone(published.content), previousPending = [...published.pendingFieldIds]; published.content = value;
    const changed = content.pending(published.content, previousContent), protectedFields = new Set(decode(await required(db, SQL['drafts.rs']![2]!, [published.id], row => text(row, 0)), repository.StringArraySerde));
    for (const id of published.reviewedFieldIds) if (changed.includes(id)) protectedFields.add(id); published.reviewedFieldIds = published.reviewedFieldIds.filter(id => !changed.includes(id)); published.revision++;
    if (input.editorKind === 'human') {if (previousPending.length === 0) published.reviewBaseline = structuredClone(published.content); else published.reviewBaseline = content.replaceFields(published.reviewBaseline, published.content, changed.filter(id => !previousPending.includes(id)), true);}
    published.pendingFieldIds = content.pending(published.content, published.reviewBaseline); const protection = sorted([...protectedFields].filter(id => published.pendingFieldIds.includes(id)));
    const source = await required(db, SQL['drafts.rs']![3]!, [draft.id], row => optionalText(row, 0)); await repository.persistRevision(db, published, input.editorKind, source, protection);
    const name = published.content === null ? null : string(field(published.content.some, 'name')); if (name !== null) {await sqlExecute(db, SQL['drafts.rs']![4]!, [published.id, name]); published.title = name;}
    const saved: Receipt = {requestId: input.requestId, resourceId: published.id, revision: published.revision, contentHash: hash(encodeOption(published.content))}; phase = 'receipt';
    await saveReceipt(db, saved, 'write', requestHash, input.conversationId, input.submissionId); await sqlExecute(db, SQL['drafts.rs']![5]!, [draft.id, draft.revision]);
    const result: WriteResult = {status: 'applied', resource: published, draft: null, errors: [], receipt: saved, validationOrigin: null}; await saveOperation(db, input, requestHash, result); return [result, true];
  }
}
export async function patch(policy: GenerationPolicySource, reading: PaperReadingSource, db: Connection, input: PatchDraft): Promise<WriteResult> {try {return await patchWith(new StaticHbsSources(policy, reading), db, input);} catch (cause) {if (BoundaryError.isStatic(cause, (value): value is string => typeof value === 'string')) throw cause.intoStatic(); throw cause;}}
export async function patchWith<P>(sources: HbsSources<P>, db: Connection, input: PatchDraft): Promise<WriteResult> {
  let identity; try {identity = hash(encode(input, PatchDraftSerde));} catch (cause) {throw transaction.before<P>(cause, 'receipt');}
  let prior; try {prior = await operation(db, input.requestId, identity);} catch (cause) {throw transaction.before<P>(cause, 'receipt');} if (prior !== null) return prior;
  let saved; try {saved = await receipt(db, input.requestId, identity);} catch (cause) {throw transaction.before<P>(cause, 'receipt');}
  if (saved !== null) {let resource; try {resource = await repository.get(db, saved.resourceId);} catch (cause) {throw transaction.before<P>(cause, 'read');} return {status: 'applied', resource, draft: null, errors: [], receipt: saved, validationOrigin: null};}
  if (input.edits.length === 0 || input.edits.length > 64) throw transaction.before<P>(new Error('Invalid', 'patch需包含1–64处精确替换'), 'validation');
  let draft; try {draft = await repository.getDraft(db, input.resourceId, input.conversationId);} catch (cause) {throw transaction.before<P>(cause, 'read');} if (draft === null) throw transaction.before<P>(new Error('NotFound'), 'read'); if (draft.id !== input.draftId || draft.revision !== input.expectedDraftRevision) throw transaction.before<P>(new Error('Conflict'), 'validation');
  let raw = draft.content;
  for (const edit of input.edits) {if (edit.oldText === '' || raw.split(edit.oldText).length - 1 !== 1) throw transaction.before<P>(new Error('Invalid', 'patch旧文须在当前草稿中唯一匹配；草稿保留'), 'validation'); const position = raw.indexOf(edit.oldText); raw = raw.slice(0, position) + edit.newText + raw.slice(position + edit.oldText.length);}
  return executeWith(sources, db, {resourceId: input.resourceId, expectedRevision: input.expectedRevision, content: raw, requestId: input.requestId, conversationId: input.conversationId, expectedDraftRevision: input.expectedDraftRevision, sourceSnapshotId: null, submissionId: input.submissionId, editorKind: 'agent'}, identity);
}
export async function receipt(db: Connection, request: string, requestHash: string): Promise<Receipt | null> {const row = await optional(db, SQL['drafts.rs']![6]!, [request], row => [text(row, 0), integer(row, 1), text(row, 2), text(row, 3)] as const); if (row === null) return null; if (row[3] !== requestHash) throw new Error('Invalid', '请求身份已用于不同内容'); return {requestId: request, resourceId: row[0], revision: row[1], contentHash: row[2]};}
export async function saveReceipt(db: Connection, receipt: Receipt, operation: string, requestHash: string, conversation: string | null, submission: string | null): Promise<void> {await sqlExecute(db, SQL['drafts.rs']![7]!, [receipt.requestId, receipt.resourceId, receipt.revision, receipt.contentHash, operation, requestHash, conversation, submission]);}
export async function appliedContentForSubmission(db: Connection, conversation: string, submission: string, resource: string): Promise<JsonOption> {const raw = await optional(db, SQL['drafts.rs']![8]!, [conversation, submission, resource], row => optionalText(row, 0)); return raw === null ? null : {some: decode(raw)};}
async function operation(db: Connection, request: string, fingerprint: string): Promise<WriteResult | null> {const row = await optional(db, SQL['drafts.rs']![9]!, [request], row => [text(row, 0), text(row, 1)] as const); if (row === null) return null; if (row[0] !== fingerprint) throw new Error('Invalid', '请求身份已用于不同操作'); return decode(row[1], WriteResultSerde);}
export async function saveOperation(db: Connection, input: WriteDraft, fingerprint: string, result: WriteResult): Promise<void> {await sqlExecute(db, SQL['drafts.rs']![10]!, [input.requestId, input.resourceId, fingerprint, encode(result, WriteResultSerde), input.conversationId, input.submissionId]);}
export async function queryOutcome(db: Connection, request: string): Promise<WriteResult | null> {const raw = await optional(db, SQL['drafts.rs']![11]!, [request], row => text(row, 0)); return raw === null ? null : decode(raw, WriteResultSerde);}
