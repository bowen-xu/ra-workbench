// Original provenance.rs. Exact field source identities follow content versions and active/retained aliases.
import {isDeepStrictEqual} from 'node:util';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiEvidenceItemSerde} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {explicitEvidence, type ExplicitReadingEvidence, ExplicitEvidenceError} from '../ai/structured-resource-validation/explicit.mts';
import type {Connection} from '../storage/connection.mts';
import {Error, decode, encode} from './index.mts';
import type {Resource} from './model.mts';
import * as content from './content.mts';
import {SQL} from './original-sql.mts';
import {query, execute, text, optionalText, integer} from './sql-values.mts';
import {object, sorted} from './json-values.mts';
const sql = SQL['provenance.rs']!;
export function fieldSources(db: Connection, id: string, revision: bigint, field: string): Promise<string[]> {return query(db, sql[0]!, [id, revision, field], row => text(row, 0));}
export async function setFieldSources(db: Connection, id: string, revision: bigint, field: string, sources: readonly string[]): Promise<void> {await execute(db, sql[1]!, [id, revision, field]); for (const source of sources) await execute(db, sql[2]!, [id, revision, field, source]);}
export async function persist(db: Connection, resource: Resource, explicit: string | null, fallback: string | null): Promise<void> {
  if (resource.kind === 'readingTemplate') return;
  const history = await query(db, sql[3]!, [resource.id, resource.revision], row => [integer(row, 0), optionalText(row, 1), optionalText(row, 2)] as const);
  for (const [field, value] of content.fields(resource.content)) {
    let sources: string[] = [];
    for (const [revision, raw, source] of history) {
      const previous = content.fields(raw === null ? null : {some: decode(raw)}), key = matchingKey(previous, field, value);
      if (explicit !== null && key === null) break;
      if (key !== null) {sources = await fieldSources(db, resource.id, revision, key); if (sources.length === 0 && source !== null) sources.push(source); break;}
    }
    if (sources.length === 0 && explicit === null && history.length !== 0) sources = await fieldSources(db, resource.id, history[0]![0], field);
    if (sources.length === 0 && (explicit ?? fallback) !== null) sources.push((explicit ?? fallback)!);
    await setFieldSources(db, resource.id, resource.revision, field, sources);
  }
}
export async function forValidation(db: Connection, resource: Resource, value: JsonValue, explicit: string | null): Promise<Map<string, string[]>> {
  const old = content.fields(resource.content), output = new Map<string, string[]>();
  for (const [field, current] of content.fields({some: value})) {
    const changed = !old.has(field) || !isDeepStrictEqual(old.get(field), current); let sources: string[];
    if (explicit !== null && changed) sources = [explicit];
    else {
      sources = await fieldSources(db, resource.id, resource.revision, field);
      if (changed) {
        const versions = await query(db, sql[4]!, [resource.id], row => [integer(row, 0), optionalText(row, 1), optionalText(row, 2)] as const);
        for (const [revision, raw, source] of versions) {const key = matchingKey(content.fields(raw === null ? null : {some: decode(raw)}), field, current); if (key !== null) {sources = await fieldSources(db, resource.id, revision, key); if (sources.length === 0 && source !== null) sources.push(source); break;}}
      }
      if (sources.length === 0 && explicit !== null) sources.push(explicit);
    }
    output.set(field, sources);
  }
  return output;
}
function matchingKey(fields: Map<string, JsonValue>, field: string, value: JsonValue): string | null {if (fields.has(field) && isDeepStrictEqual(fields.get(field), value)) return field; const alias = field.startsWith('$retained:') ? field.slice(10) : `$retained:${field}`; return fields.has(alias) && isDeepStrictEqual(fields.get(alias), value) ? alias : null;}
export async function sources(reading: ExplicitReadingEvidence, db: Connection, resource: Resource): Promise<JsonValue> {
  if (resource.paperId === null) return [];
  const output = new Map<string, [JsonValue, Set<string>]>();
  for (const [field, value] of content.fields(resource.content)) for (const source of await fieldSources(db, resource.id, resource.revision, field)) {
    let bundle; try {bundle = await explicitEvidence(reading, db, resource.paperId, source);} catch (cause) {if (cause instanceof ExplicitEvidenceError) throw Error.fromEvidence(cause); throw cause;}
    const raw = encode(value);
    for (const item of bundle.items) {
      if (!raw.includes(`"${item.citationKey}"`)) continue; const key = `${source}:${item.id}`; let encoded;
      try {encoded = decodeJsonValue(AiEvidenceItemSerde.encode(item));} catch {throw new Error('Invalid', '无法读取原文依据');}
      if (!output.has(key)) output.set(key, [encoded, new Set()]); output.get(key)![1].add(field);
    }
  }
  return sorted(output.keys()).map(key => {const [value, fields] = output.get(key)!, row = object(value); if (row === null) throw new globalThis.Error('original evidence item must serialize to an object'); row.fieldIds = sorted(fields); return value;});
}
