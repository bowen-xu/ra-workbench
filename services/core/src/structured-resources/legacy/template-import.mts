// Original legacy/template_import.rs. Displayed reading snapshots outrank later portrait template suggestions.
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {Error, decode, encode, hash} from '../index.mts';
import type {LegacyPresentation, Resource} from '../model.mts';
import type {Candidate} from '../legacy.mts';
import * as repository from '../repository.mts';
import * as profiles from '../legacy-profiles.mts';
import {normalizedFields} from '../validation.mts';
import {SQL} from '../original-sql.mts';
import {required, optional, execute, text, boolean} from '../sql-values.mts';
import {array, field, get, int64, string} from '../json-values.mts';
export async function formal(db: Connection, paper: string, candidates: readonly Candidate[], presentation: LegacyPresentation | null, latest: Candidate | null): Promise<Resource | null> {
  const selected: [Candidate, string][] = [];
  if (presentation !== null) for (const item of presentation.fields) {const candidate = candidates.find(candidate => candidate.id === item.candidateId); if (candidate !== undefined) selected.push([candidate, item.fieldId]);}
  else if (latest !== null) for (const item of array(field(latest.payload, 'fields')) ?? []) {const id = string(field(item, 'field')); if (id !== null) selected.push([latest, id]);}
  const custom = selected.some(([candidate]) => array(field(field(candidate.payload, 'paperTemplate'), 'fields')) !== null), refs: [string, bigint][] = [];
  for (const [candidate] of selected) for (const reference of references(candidate.payload)) if (!refs.some(value => isDeepStrictEqual(value, reference))) refs.push(reference);
  if (selected.length === 0) {const raw = await optional(db, SQL['legacy/template_import.rs']![0]!, [paper], row => text(row, 0)); if (raw !== null) {let value; try {value = decode(raw);} catch {throw new Error('Invalid', '旧阅读框架选择无效');} refs.splice(0, refs.length, ...parseRefs(value));} if (refs.length === 0 && await required(db, SQL['legacy/template_import.rs']![1]!, [paper], row => boolean(row, 0))) refs.push(['generic_overview', 1n]);}
  if (!custom && refs.length === 0) return null;
  const definitions: JsonValue[] = [], seen = new Set<string>();
  for (const [candidate, id] of selected) {
    if (seen.has(id)) continue; seen.add(id);
    const saved = (array(field(field(candidate.payload, 'paperTemplate'), 'fields')) ?? []).find(value => field(value, 'id') === id);
    const definition = saved === undefined ? await profileDefinition(db, candidate.payload, id) : (normalizedFields([saved]) as JsonValue[])[0]!; definitions.push(definition);
  }
  if (selected.length === 0) for (const [id, version] of refs) {const template = await profiles.resolve(db, id, version); for (const item of array(field(template.content?.some, 'fields')) ?? []) {const key = string(field(item, 'id')); if (key !== null && !seen.has(key)) {seen.add(key); definitions.push(structuredClone(item));}}}
  let target: Resource;
  if (!custom && refs.length === 1) target = await profiles.resolve(db, refs[0]![0], refs[0]![1]);
  else {
    if (definitions.length === 0) return null; if (definitions.length > 20) throw new Error('Invalid', '旧混合阅读模板超过20字段，无法安全迁移；原候选与正文已保留，请先恢复该展示配置');
    target = await repository.findByPaper(db, paper, 'readingTemplate');
    if (target.revision === 0n) {target.content = {some: {kind: 'reading_template_v1', schemaVersion: 1n, name: '本文阅读模板', fields: structuredClone(definitions)}}; target.reviewBaseline = structuredClone(target.content); target.revision = 1n; await repository.persistRevision(db, target, 'migration', null, []);}
  }
  const audit = {profileRefs: refs.map(([profileId, profileVersion]) => ({profileId, profileVersion})), fields: definitions, templateResourceId: target.id, templateResourceRevision: target.revision};
  await execute(db, SQL['legacy/template_import.rs']![2]!, [`paper-profile-adoption:${paper}`, target.id, encode(audit)]); return target;
}
function parseRefs(value: JsonValue): [string, bigint][] {const entries = array(value); if (entries === null) throw new Error('Invalid', '旧阅读框架引用无效'); return entries.map(reference => {const id = string(field(reference, 'profileId')), version = int64(field(reference, 'profileVersion')); if (id === null) throw new Error('Invalid', '旧阅读框架身份无效'); if (version === null || version <= 0n) throw new Error('Invalid', '旧阅读框架版本无效'); return [id, version];});}
function references(value: JsonValue): [string, bigint][] {if (field(value, 'profileId') === 'generic_overview_v1') return [['generic_overview', 1n]]; const refs = get(value, 'profileRefs'); return refs === undefined ? [] : parseRefs(refs);}
async function profileDefinition(db: Connection, value: JsonValue, id: string): Promise<JsonValue> {for (const [profile, version] of references(value)) {const template = await profiles.resolve(db, profile, version), definition = (array(field(template.content?.some, 'fields')) ?? []).find(value => field(value, 'id') === id); if (definition !== undefined) return structuredClone(definition);} throw new Error('Invalid', `旧字段${id}没有对应冻结框架版本中的定义`);}
export async function proposal(db: Connection, paper: string, portrait: Candidate): Promise<void> {
  const target = await repository.findByPaper(db, paper, 'readingTemplate'); if (target.revision !== 0n) return;
  const raw = encode({kind: 'reading_template_v1', schemaVersion: 1n, name: '本文阅读模板', fields: normalizedFields(field(portrait.payload, 'template'))}); await execute(db, SQL['legacy/template_import.rs']![3]!, [randomUUID(), target.id, raw, hash(raw), portrait.bundle]);
}
