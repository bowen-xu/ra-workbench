import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original content.rs. Field identity, retained fields, metadata and order remain independent review units.
import {isDeepStrictEqual} from 'node:util';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const compare = (left: string, right: string): number => Buffer.compare(Buffer.from(left), Buffer.from(right));
function object(value: JsonValue): Record<string, JsonValue> | null {return isJsonObject(value) ? value : null;}
function array(value: JsonValue): JsonValue[] | null {const content = object(value); if (content === null) return null; const entries = Object.hasOwn(content, 'fields') ? content.fields : content.claims; return Array.isArray(entries) ? entries : null;}
function id(value: JsonValue): string | null {const content = object(value); if (content === null) return null; const identity = Object.hasOwn(content, 'field') ? content.field : content.id; return typeof identity === 'string' ? identity : null;}
export function fields(content: JsonOption): Map<string, JsonValue> {
  if (content === null) return new Map(); const entries = array(content.some);
  if (entries === null) return new Map([['content', structuredClone(content.some)]]);
  const result = new Map<string, JsonValue>(); for (const entry of entries) {const key = id(entry); if (key !== null) result.set(key, structuredClone(entry));}
  const retained = object(content.some)?.retainedFields; if (Array.isArray(retained)) for (const entry of retained) {const key = id(entry); if (key !== null) result.set(`$retained:${key}`, structuredClone(entry));}
  const metadata = structuredClone(content.some), value = object(metadata); if (value !== null) {delete value.fields; delete value.claims; delete value.retainedFields;}
  result.set('$metadata', metadata); result.set('$order', entries.flatMap(entry => {const value = id(entry); return value === null ? [] : [value];}));
  return new Map([...result].sort(([a], [b]) => compare(a, b)));
}
export function pending(current: JsonOption, baseline: JsonOption): string[] {const left = fields(current), right = fields(baseline); return [...new Set([...left.keys(), ...right.keys()])].sort(compare).filter(key => left.has(key) !== right.has(key) || !isDeepStrictEqual(left.get(key), right.get(key)));}
export function replaceFields(target: JsonOption, source: JsonOption, ids: readonly string[], baseline: boolean): JsonOption {
  if (ids.includes('content')) return structuredClone(source);
  if (target === null) {if (source === null) return target; target = {some: {[Object.hasOwn(object(source.some) ?? {}, 'claims') ? 'claims' : 'fields']: []}};}
  let value = target.some, key = Object.hasOwn(object(value) ?? {}, 'claims') ? 'claims' : 'fields';
  if (ids.includes('$metadata')) {const previous = object(value), entries = structuredClone(previous?.[key] ?? []), retained = previous?.retainedFields, metadata = source === null ? {} : structuredClone(source.some), current = object(metadata); if (current !== null) {delete current.claims; delete current.fields; delete current.retainedFields; current[key] = entries; if (retained !== undefined) current.retainedFields = structuredClone(retained);} target = {some: metadata}; value = metadata;}
  const sourceFields = fields(source), current = object(value);
  for (const field of ids.filter(key => key.startsWith('$retained:')).map(key => key.slice(10))) {
    if (current === null) throw new Error('original retained field target must be an object'); current.retainedFields ??= [];
    if (!Array.isArray(current.retainedFields)) throw new Error('original retained field target must be an array');
    const entries = current.retainedFields, position = entries.findIndex(entry => id(entry) === field), saved = sourceFields.get(`$retained:${field}`);
    if (position >= 0 && saved !== undefined) entries[position] = structuredClone(saved); else if (position >= 0) entries.splice(position, 1); else if (saved !== undefined) entries.push(structuredClone(saved));
  }
  const orderValue = sourceFields.get('$order'), order = Array.isArray(orderValue) ? orderValue : [], sourceKey = source === null ? key === 'claims' ? 'id' : 'field' : Object.hasOwn(object(source.some) ?? {}, 'claims') ? 'id' : 'field';
  const entries = object(value)?.[key]; if (!Array.isArray(entries)) return target;
  if (ids.includes('$order')) {
    for (const field of order) if (typeof field === 'string' && entries.every(entry => id(entry) !== field) && baseline) entries.push({[sourceKey]: field});
    entries.sort((a, b) => {const index = (entry: JsonValue) => {const position = order.findIndex(value => typeof value === 'string' && value === id(entry)); return position < 0 ? Number.MAX_SAFE_INTEGER : position;}; return index(a) - index(b);});
  }
  for (const field of ids.filter(field => !field.startsWith('$'))) {
    const position = entries.findIndex(entry => id(entry) === field), saved = sourceFields.get(field);
    if (position >= 0 && saved !== undefined) entries[position] = structuredClone(saved); else if (position >= 0) entries.splice(position, 1);
    else if (saved !== undefined) {const sourcePosition = order.findIndex(value => value === field); let index = entries.length; if (sourcePosition >= 0) for (const following of order.slice(sourcePosition + 1)) {const found = entries.findIndex(entry => id(entry) === following); if (found >= 0) {index = found; break;}} entries.splice(index, 0, structuredClone(saved));}
  }
  return target;
}
