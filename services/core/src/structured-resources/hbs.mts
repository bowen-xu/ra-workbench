// Original hbs.rs. Shared full-document HBS commit retains original validation, provenance, verification and revision ownership.
import {isDeepStrictEqual} from 'node:util';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import {Failure, FailureCause, Flow} from '../ai/structured-resource-validation/flow.mts';
import type {HbsSources} from '../hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import {Error, decode, encode, optionValue} from './index.mts';
import type {ValidationIssue} from './model.mts';
import * as repository from './repository.mts';
import * as validation from './validation.mts';
import * as content from './content.mts';
import {requireLegacyImported} from './legacy-guard.mts';
import {SQL} from './original-sql.mts';
import {required, execute, boolean, text} from './sql-values.mts';
import {field, sorted, string} from './json-values.mts';
function storageError(error: Error): string {const code = error.kind === 'NotFound' ? 'MODEL_NOT_FOUND' : error.kind === 'Conflict' ? 'MODEL_VERSION_CONFLICT' : error.kind === 'Invalid' || error.kind === 'Evidence' ? 'MODEL_INVALID_DOCUMENT' : error.kind === 'LegacyImportRequired' ? 'MODEL_LEGACY_IMPORT_REQUIRED' : error.kind === 'LegacyImportConflict' ? 'MODEL_LEGACY_IMPORT_CONFLICT' : 'MODEL_STORAGE_ERROR'; return `${code}：${error.message}`;}
function storageFailure(error: Error): Failure<string> {return storageFailureAt(error, 'read');}
function storageFailureAt(error: Error, phase: string): Failure<string> {return new Failure(storageError(error), error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error.databaseError)) : FailureCause.Original);}
export async function prepareValidationSources<P>(sources: HbsSources<P>, db: Connection, id: string): Promise<void> {
  if (!sources.eagerValidationSources()) {let resource; try {resource = await repository.getHeader(db, id);} catch (cause) {throw Flow.fail(storageFailure(cause as Error));} if (resource.kind === 'readingTemplate') return;}
  sources.require();
}
export async function validatePreservedWith<P>(sources: HbsSources<P>, db: Connection, id: string, value: JsonValue): Promise<void> {
  if (value === null) return; let resource; try {resource = await repository.get(db, id);} catch (cause) {throw Flow.fail(storageFailure(cause as Error));}
  try {await validation.validateReviewLazyWith(sources, db, resource, encode(value));} catch (cause) {throw (cause as Flow<ValidationIssue[], P>).mapError(issues => issueMessage('MODEL_RECOVERY_INVALID', issues));}
}
export async function read(db: Connection, id: string): Promise<JsonValue> {try {return await readFailure(db, id);} catch (cause) {throw (cause as Failure<string>).error;}}
export async function readFailure(db: Connection, id: string): Promise<JsonValue> {
  let resource; try {resource = await repository.get(db, id);} catch (cause) {throw storageFailure(cause as Error);}
  return {version: resource.revision, saved: optionValue(resource.content), baseline: optionValue(resource.reviewBaseline)};
}
export async function commitWith<P>(sources: HbsSources<P>, tx: Connection, id: string, expected: bigint, saved: JsonValue, baseline: JsonValue): Promise<JsonValue> {
  let resource; try {resource = await repository.get(tx, id);} catch (cause) {throw Flow.fail(storageFailure(cause as Error));}
  if (resource.revision !== expected) throw Flow.original('MODEL_VERSION_CONFLICT：结构化资源已更新');
  if (resource.paperId !== null) {try {await requireLegacyImported(tx, resource.paperId);} catch (cause) {throw Flow.fail(storageFailure(cause as Error));}}
  let draftPending; try {draftPending = await required(tx, SQL['hbs.rs']![0]!, [id], row => boolean(row, 0));} catch (cause) {throw sqlFailure<P>(cause, 'read');}
  if (draftPending) throw Flow.original('MODEL_DRAFT_PENDING：资源仍有修复草稿，请先在原草稿流程处理；正文、基线与草稿均已保留');
  if (Buffer.byteLength(encode(saved)) > 8 * 1024 * 1024 || Buffer.byteLength(encode(baseline)) > 8 * 1024 * 1024) throw Flow.original('MODEL_REQUEST_TOO_LARGE：结构化正文或基线超过容量限制');
  let checked = null;
  if (saved !== null) {try {checked = {some: await validation.validateReviewLazyWith(sources, tx, resource, encode(saved))};} catch (cause) {throw (cause as Flow<ValidationIssue[], P>).mapError(issues => issueMessage('MODEL_INVALID_DOCUMENT', issues));}}
  if (baseline !== null) {try {await validation.validateReviewLazyWith(sources, tx, resource, encode(baseline));} catch (cause) {throw (cause as Flow<ValidationIssue[], P>).mapError(issues => issueMessage('MODEL_INVALID_BASELINE', issues));}}
  const previous = content.fields(resource.content), next = content.fields(checked), changed = content.pending(checked, resource.content), previouslyReviewed = [...resource.reviewedFieldIds];
  resource.reviewedFieldIds = resource.reviewedFieldIds.filter(id => isDeepStrictEqual(previous.get(id), next.get(id)));
  let raw; try {raw = await required(tx, SQL['hbs.rs']![1]!, [id], row => text(row, 0));} catch (cause) {throw sqlFailure<P>(cause, 'read');}
  let protectedFields: Set<string>; try {protectedFields = new Set(decode(raw, repository.StringArraySerde));} catch (cause) {throw Flow.original((cause as Error).message);}
  const beforeBaseline = content.fields(resource.reviewBaseline), afterBaseline = content.fields({some: baseline});
  protectedFields = new Set([...protectedFields].filter(id => isDeepStrictEqual(beforeBaseline.get(id), afterBaseline.get(id))));
  for (const id of previouslyReviewed) if (changed.includes(id)) protectedFields.add(id);
  resource.content = checked; resource.reviewBaseline = baseline === null ? null : {some: baseline}; resource.pendingFieldIds = content.pending(resource.content, resource.reviewBaseline);
  protectedFields = new Set([...protectedFields].filter(id => resource.pendingFieldIds.includes(id))); resource.revision++;
  try {await repository.persistRevision(tx, resource, 'human', null, sorted(protectedFields));} catch (cause) {throw Flow.fail(storageFailureAt(cause as Error, 'write'));}
  const name = resource.content === null ? null : string(field(resource.content.some, 'name'));
  if (name !== null) {try {await execute(tx, SQL['hbs.rs']![2]!, [id, name]);} catch (cause) {throw sqlFailure<P>(cause, 'write');}}
  try {return await readFailure(tx, id);} catch (cause) {throw Flow.fail(cause as Failure<string>);}
}
function issueMessage(code: string, issues: readonly ValidationIssue[]): string {return `${code}：${issues.map(issue => `${issue.code} ${issue.path} ${issue.message}`).join('；')}`;}
function sqlFailure<P>(cause: unknown, phase: string): Flow<string, P> {const error = cause as Error, original = error.databaseError ?? error; return Flow.fail(Failure.sql(original.message, phase, original));}
