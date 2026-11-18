// Original retention.rs. Template changes preserve field bodies and independent review/verification state.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/binary-serde';
import type {Connection} from '../storage/connection.mts';
import type {HbsSources} from '../hbs-storage/boundary.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {Error, encode} from './index.mts';
import type {Resource} from './model.mts';
import * as content from './content.mts';
import {validateReviewWith} from './validation.mts';
import {array, field, get, object, string} from './json-values.mts';
function fieldId(value: JsonValue): string {const id = string(field(value, 'field')); if (id === null || id.length === 0) throw '保留字段缺少有效field身份'; return id;}
function retained(value: JsonOption): JsonValue[] {const fields = value === null ? undefined : get(value.some, 'retainedFields'); if (fields === undefined) return []; if (!Array.isArray(fields)) throw 'retainedFields必须为字段数组'; return structuredClone(fields);}
export function preserve(previous: JsonOption, proposed: JsonValue): void {
  const old = retained(previous), existing = new Set(old.map(fieldId)), values = retained({some: proposed}), ids = new Set<string>();
  for (const value of values) {const id = fieldId(value); if (!existing.has(id)) throw '不能新建保留字段；字段结构变更必须通过模板确认'; if (ids.has(id) || !['filled', 'partial', 'not_found'].includes(string(field(value, 'status')) ?? '') || !Array.isArray(field(value, 'statements'))) throw '保留字段身份重复或正文结构无效'; ids.add(id);}
  for (const value of old) {const id = fieldId(value); if (!ids.has(id)) {ids.add(id); values.push(value);}}
  const active = new Set((array(field(proposed, 'fields')) ?? []).flatMap(field_ => {const id = string(field(field_, 'field')); return id === null ? [] : [id];}));
  if (values.some(value => active.has(fieldId(value)))) throw '现行字段与保留字段不能使用相同身份';
  if (values.length !== 0 || get(proposed, 'retainedFields') !== undefined) {const value = object(proposed); if (value === null) throw '结构化阅读必须是JSON对象'; value.retainedFields = values;}
}
export function reframe(resource: Resource, template: Resource): void {
  const definitions = template.content === null ? null : array(field(template.content.some, 'fields')); if (definitions === null) throw new Error('Invalid', '采用的模板缺少字段定义');
  const snapshotFields = structuredClone(definitions); for (const field_ of snapshotFields) {const value = object(field_); if (value === null) throw new globalThis.Error('original template definition must be an object'); value.claimIds = [];}
  const snapshot = {templateResourceId: template.id, templateResourceRevision: template.revision, fields: snapshotFields};
  for (const option of [resource.content, resource.reviewBaseline]) {
    if (option === null) continue; const value = option.some, active = array(field(value, 'fields')); if (active === null) throw new Error('Invalid', '原结构化阅读字段无效');
    let archived; try {archived = retained(option);} catch (cause) {throw new Error('Invalid', String(cause));}
    const byId = new Map<string, JsonValue>(); try {for (const field_ of [...archived, ...active]) byId.set(fieldId(field_), structuredClone(field_));} catch (cause) {throw new Error('Invalid', String(cause));}
    const nextActive: JsonValue[] = [], nextRetained: JsonValue[] = [];
    for (const definition of definitions) {const id = string(field(definition, 'id')); if (id === null) throw new Error('Invalid', '采用的模板字段身份无效'); nextActive.push(byId.get(id) ?? {field: id, status: 'not_found', statements: []}); byId.delete(id);}
    for (const field_ of [...archived, ...active]) {let id; try {id = fieldId(field_);} catch (cause) {throw new Error('Invalid', String(cause));} if (byId.has(id)) {nextRetained.push(byId.get(id)!); byId.delete(id);}}
    const row = object(value); if (row === null) throw new Error('Invalid', '原结构化阅读必须是JSON对象'); row.profileId = 'paper_template_v1'; delete row.profileRefs; row.paperTemplate = structuredClone(snapshot); row.fields = nextActive; if (nextRetained.length !== 0) row.retainedFields = nextRetained; else delete row.retainedFields;
  }
  resource.reviewedFieldIds = remapKeys(resource, resource.reviewedFieldIds); resource.pendingFieldIds = content.pending(resource.content, resource.reviewBaseline);
}
export function remapKeys(resource: Resource, keys: readonly string[]): string[] {
  const value = resource.content?.some, collect = (key: string) => new Set((array(field(value, key)) ?? []).flatMap(value => {const id = string(field(value, 'field')); return id === null ? [] : [id];})), active = collect('fields'), inactive = collect('retainedFields');
  return keys.map(key => {const id = key.startsWith('$retained:') ? key.slice(10) : key; return inactive.has(id) ? `$retained:${id}` : active.has(id) ? id : key;});
}
export async function validateReframedWith<P>(sources: HbsSources<P>, db: Connection, before: Resource, after: Resource): Promise<void> {
  if (after.content === null) return; const base = structuredClone(before); base.templateRef = structuredClone(after.templateRef); const body = encode(after.content.some); let validation;
  try {validation = sources.require();} catch (cause) {throw (cause as Flow<string, P>).mapError(message => new Error('Invalid', message));}
  try {await validateReviewWith(validation, db, base, body);} catch (cause) {throw (cause as Flow<import('./model.mts').ValidationIssue[], P>).mapError(issues => new Error('Invalid', `采用该模板后正文不符合约定格式，正式内容和提案均已保留：${issues.map(issue => issue.message).join('；')}`));}
}
