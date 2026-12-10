// Original retention.rs. Retained-field preservation check for Agent text-tools structured validation.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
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
