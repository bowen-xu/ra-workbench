// Original validation.rs. Existing selected policy and evidence owners validate exact formal content; manual and retained content keep original rules.
import {isDeepStrictEqual} from 'node:util';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {Connection} from '../storage/connection.mts';
import {AiError, type AiFailureDetails} from '../ai/error.mts';
import {Failure, FailureCause, Flow} from '../ai/structured-resource-validation/flow.mts';
import {validateManyWith, type ValidationSources} from '../ai/structured-resource-validation.mts';
import {ValidationHbsSources, type HbsSources} from '../hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import {Error, encode} from './index.mts';
import type {Resource, ValidationIssue} from './model.mts';
import * as retention from './retention.mts';
import * as provenance from './provenance.mts';
import * as content from './content.mts';
import {SQL} from './original-sql.mts';
import {required, optionalText} from './sql-values.mts';
import {array, field, get, int64, object, sorted, string} from './json-values.mts';
import {validateFieldSourcesWith} from './validation/evidence.mts';
export function validateReviewWith<P>(sources: ValidationSources<P>, db: Connection, resource: Resource, raw: string): Promise<JsonValue> {return validateInnerWith(new ValidationHbsSources(sources), db, resource, raw, null, true, false);}
export function validateWriteWith<P>(sources: HbsSources<P>, db: Connection, resource: Resource, raw: string, source: string | null, human: boolean): Promise<JsonValue> {return validateInnerWith(sources, db, resource, raw, source, human, true);}
export function validateReviewLazyWith<P>(sources: HbsSources<P>, db: Connection, resource: Resource, raw: string): Promise<JsonValue> {return validateInnerWith(sources, db, resource, raw, null, true, false);}
function resourceFailure(error: Error): Failure<ValidationIssue[]> {return new Failure([issue(error.message)], error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql('source-read', error.databaseError)) : FailureCause.Original);}
async function validateInnerWith<P>(sources: HbsSources<P>, db: Connection, resource: Resource, raw: string, source: string | null, human: boolean, preserveInactive: boolean): Promise<JsonValue> {
  let value: JsonValue; try {value = decodeJsonValue(Buffer.from(raw));} catch {throw Flow.original([jsonIssue(raw)]);}
  if (resource.kind === 'portrait' && typeof field(value, 'coverage') !== 'string') throw Flow.original([{path: '$.coverage', code: 'invalid_type', message: 'coverage 必须是描述实际阅读范围的字符串，不能是对象、数组或 null'} satisfies ValidationIssue]);
  if (resource.kind === 'structuredReading') {
    if (resource.templateRef === null && (field(value, 'profileId') === 'paper_template_v1' || get(value, 'paperTemplate') !== undefined)) throw Flow.original([issue('本文阅读模板尚未确认并采用；不能直接使用画像建议中的模板生成或写入正式阅读记录')]);
    try {retention.preserve(preserveInactive ? structuredClone(resource.content) : {some: structuredClone(value)}, value);} catch (cause) {throw Flow.original([issue(String(cause))]);}
  }
  let validated: JsonValue;
  if (resource.kind === 'readingTemplate') {
    let policy; try {policy = sources.policyOnly();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => [issue(message)]);}
    try {validated = await policy.validateEditableTemplate(value) as JsonValue;} catch (cause) {throw (cause as Flow<AiError, P>).mapError(error => [{path: '$', code: 'invalid_content', message: error.message}]);}
  } else {
    let validation; try {validation = sources.require();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => [issue(message)]);}
    let fieldSources; try {fieldSources = await provenance.forValidation(db, resource, value, source);} catch (cause) {throw Flow.fail(resourceFailure(cause as Error));}
    try {await validateFieldSourcesWith(validation.reading, db, resource, value, fieldSources);} catch (cause) {throw Flow.fail((cause as Failure<ValidationIssue>).mapError(issue => [issue]));}
    const sourceIds = sorted(new Set([...fieldSources.values()].flat())), checked = structuredClone(value), row = object(checked), retained = row?.retainedFields;
    if (row !== null) delete row.retainedFields;
    if (retained !== undefined) {try {await validateRetainedWith(validation, db, resource, retained, sourceIds, human);} catch (cause) {throw (cause as Flow<string, P>).mapError(message => [issue(message)]);}}
    let hasManual; try {hasManual = separateManualStatements(checked, resource, human);} catch (cause) {throw Flow.original([{path: '$.fields', code: 'invalid_manual_content', message: String(cause)} satisfies ValidationIssue]);}
    try {validated = await validateManyWith(validation, db, resource.paperId ?? '', resource.kind, checked, sourceIds) as JsonValue;} catch (cause) {throw (cause as Flow<AiError, P>).mapError(error => [contentIssue(error)]);}
    if (hasManual || retained !== undefined) validated = value;
  }
  value = validated;
  if (resource.kind === 'structuredReading' && resource.templateRef !== null) {
    const reference = resource.templateRef; let expected;
    try {expected = await required(db, SQL['validation.rs']![0]!, [reference.resourceId, reference.revision], row => optionalText(row, 0));} catch (cause) {const error = cause as Error; throw Flow.fail(Failure.sql([issue('无法读取采用的模板版本')], 'read', error.databaseError ?? error));}
    if (expected !== null) {
      let template: JsonValue | undefined; try {template = decodeJsonValue(Buffer.from(expected));} catch { /* Original invalid stored template JSON leaves this check to its owner. */ }
      if (template !== undefined) {
        const ids = (value: JsonValue, key: string) => (array(field(value, 'fields')) ?? []).flatMap(value => {const id = string(field(value, key)); return id === null ? [] : [id];});
        if (!isDeepStrictEqual(ids(template, 'id'), ids(value, 'field'))) throw Flow.original([issue('写入字段或顺序与当前采用的模板不一致')]);
        const snapshot = get(value, 'paperTemplate');
        if (snapshot === undefined) throw Flow.original([issue('已采用模板的阅读记录必须携带准确模板身份与版本')]);
        if (!isDeepStrictEqual(normalizedFields(field(snapshot, 'fields')), normalizedFields(field(template, 'fields')))) throw Flow.original([issue('本文模板字段定义与采用的准确模板版本不一致')]);
        if (string(get(snapshot, 'templateResourceId')) !== reference.resourceId || int64(get(snapshot, 'templateResourceRevision')) !== reference.revision) throw Flow.original([issue('本文模板身份与采用版本不一致')]);
      }
    }
  }
  return value;
}
function separateManualStatements(value: JsonValue, resource: Resource, human: boolean): boolean {
  if (resource.kind !== 'structuredReading') return false; const old = content.fields(resource.content), fields = array(field(value, 'fields')); if (fields === null) return false; let hasManual = false;
  for (const field_ of fields) {
    const fieldId = string(field(field_, 'field')) ?? '', status = structuredClone(field(field_, 'status')), statements = array(field(field_, 'statements')); if (statements === null) continue; const retained: JsonValue[] = [];
    for (const statement of statements) {
      const role = string(field(statement, 'epistemicRole')) ?? '', manual = ['working_note', 'hypothesis', 'question'].includes(role), prior = old.get(fieldId) ?? old.get(`$retained:${fieldId}`), unchanged = (array(field(prior, 'statements')) ?? []).some(value => isDeepStrictEqual(value, statement));
      if (manual && (human || unchanged)) {
        const id = string(field(statement, 'id')), text = string(field(statement, 'text')), body = object(statement), evidenceIds = array(field(statement, 'evidenceItemIds'));
        if (status !== 'filled' || id === null || id.length === 0 || Buffer.byteLength(id) > 80 || text === null || rustTrim(text) === '' || body === null || Object.keys(body).some(key => !['id', 'text', 'epistemicRole', 'evidenceItemIds', 'evidenceQuotes'].includes(key)) || evidenceIds === null || evidenceIds.some(id => typeof id !== 'string' || id.length === 0 || Buffer.byteLength(id) > 80)) throw `人工字段${fieldId}的正文或来源格式无效`;
        hasManual = true;
      } else retained.push(statement);
    }
    const row = object(field_); if (row === null) throw new globalThis.Error('original field object is required'); row.statements = retained; if (retained.length === 0) row.status = 'not_found';
  }
  return hasManual;
}
async function validateRetainedWith<P>(sources: ValidationSources<P>, db: Connection, resource: Resource, retained: JsonValue, sourceIds: readonly string[], human: boolean): Promise<void> {
  const value = {fields: structuredClone(retained)}; try {separateManualStatements(value, resource, human);} catch (cause) {throw Flow.original(String(cause));}
  for (const original of array(value.fields) ?? []) {
    const row = object(structuredClone(original)); if (row === null) throw new globalThis.Error('original retained field must be an object'); row.field = 'research_question';
    const fields: JsonValue[] = [row, ...['approach', 'key_result', 'conclusion', 'limitation', 'open_question'].map(field => ({field, status: 'not_found', statements: []}))];
    try {await validateManyWith(sources, db, resource.paperId ?? '', 'structuredReading', {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'generic_overview_v1', fields}, sourceIds);} catch (cause) {throw (cause as Flow<AiError, P>).mapError(error => error.message);}
  }
}
function contentIssue(error: AiError): ValidationIssue {const details = error.detail as AiFailureDetails; return {path: error.kind === 'Validation' ? details.path! : '$', code: 'invalid_content', message: error.kind === 'Validation' ? details.message! : error.message};}
export function normalizedFields(value: JsonValue): JsonValue {const clone = structuredClone(value); for (const field_ of array(clone) ?? []) {const row = object(field_); if (row !== null) delete row.claimIds;} return clone;}
function issue(message: string): ValidationIssue {return {path: '$.fields', code: 'template_mismatch', message};}
function jsonIssue(raw: string): ValidationIssue {
  // Node exposes an actual UTF-16 error position for syntax failures; never attach the source-containing engine message.
  let position: number | null = null; try {JSON.parse(raw);} catch (cause) {const text = cause instanceof globalThis.Error ? cause.message : '', match = /at position ([0-9]+)/u.exec(text); if (match !== null) position = Number(match[1]); else if (text.startsWith('Unexpected end of JSON input')) position = raw.length;}
  if (position === null) return {path: '$', code: 'invalid_json', message: 'JSON 格式无效'};
  const prefix = raw.slice(0, position), line = prefix.split('\n').length, column = Buffer.byteLength(prefix.slice(prefix.lastIndexOf('\n') + 1)) + 1;
  return {path: `line ${line} column ${column}`, code: 'invalid_json', message: `invalid JSON at line ${line} column ${column}`};
}
