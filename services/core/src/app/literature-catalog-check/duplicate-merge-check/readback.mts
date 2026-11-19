// Complete original duplicate_merge_check/readback.rs; real ValueRef observations, no SQL type guessing.
import {createHash} from 'node:crypto';
import type {AppStore} from '../../../storage/index.mts'; import type {Connection} from '../../../storage/connection.mts';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {requiredRow, readText, readInteger} from '../../../notes/sql-values.mts';
import {field, array, text, integer, equal} from './values.mts'; import * as fixture from './fixture.mts';
import {mergeReadback as SQL, mergeTables, mergeViews, sql} from './source-sql.mts';
export async function rows(db: Connection, query: string): Promise<JsonValue[]> {
  const statement = await db.prepare(query), names = Array.from({length: statement.columnCount()}, (_, i) => statement.columnName(i)), cursor = await statement.query([]), output: JsonValue[] = [];
  try {for (;;) {const row = await cursor.next(); if (row === null) break; const object: Record<string, JsonValue> = {};
    for (const [index, name] of names.entries()) {const cell = row.getRef(index); switch (cell.kind) {
      case 'Null': object[name] = null; break; case 'Integer': object[name] = cell.value; break;
      case 'Real': object[name] = {f64Bits: F64BitsV1.fromF64(cell.value).asString()}; break;
      case 'Text': object[name] = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(cell.value); break;
      case 'Blob': object[name] = {blobHex: Buffer.from(cell.value).toString('hex')}; break;
    }} output.push(object);
  } return output;} finally {await cursor.close(); await statement.finalize();}
}
export async function snapshot(store: AppStore): Promise<JsonValue> {const guard = await store.connection(); try {const result: Record<string, JsonValue> = {}; for (const [table, columns, order] of mergeTables) result[table] = await rows(guard.raw, `select ${columns} from ${table} order by ${order}`); for (const [name, query] of mergeViews) result[name] = await rows(guard.raw, query); return result;} finally {await guard.close();}}
export async function assertNote(store: AppStore, expected: JsonValue): Promise<void> {if (!equal(await fixture.note(store), expected)) throw new Error('merge changed the Core note document or left SQL unsettled'); const guard = await store.connection(); try {if (guard.raw.inTransaction) throw new Error('merge changed the Core note document or left SQL unsettled');} finally {await guard.close();}}
export async function placement(store: AppStore, owner: string): Promise<void> {
  const c = fixture.makeCase(), guard = await store.connection(); try {
    for (const [table, column, id] of [['attachments', 'id', c.id('attachment')], ['source_anchors', 'id', c.id('anchor')], ['reading_states', 'attachment_id', c.id('attachment')], ['identifiers', 'id', c.id('identifier')]]) {
      const actual = readText(await requiredRow(guard.raw, `select item_id from ${table} where ${column}=?1`, [id]), 'item_id'); if (actual !== owner) throw new Error(`actual merge/undo placement differs in ${table}`);
    }
    const row = await requiredRow(guard.raw, sql(SQL, 8), [fixture.NOTE]), values = Object.values(row);
    const source = values[0], label = values[1], metadata = values[2], title = readText(await requiredRow(guard.raw, sql(SQL, 9), [owner]), 'title');
    if (source !== owner || label !== title || typeof metadata !== 'string' || !metadata.includes(title)) throw new Error('Core note source/catalog/metadata projections do not follow the actual owner');
  } finally {await guard.close();}
}
export async function metadata(store: AppStore): Promise<JsonValue> {
  const guard = await store.connection(); try {const db = guard.raw, scalar = async (query: string): Promise<bigint> => {const row = await requiredRow(db, query, []); return readInteger(row, Object.keys(row)[0]);};
    const terms = await scalar(sql(SQL, 10)), concepts = await scalar(sql(SQL, 11)), representations = await rows(db, sql(SQL, 12));
    if (terms !== 1n || concepts !== 1n || representations.length === 0) throw new Error('actual trigger-mutated term/concept metadata was not read back');
    for (const row of representations) {const rendered = text(field(row, 'rendered_text')); if (integer(field(row, 'subject_revision')) !== 7n || field(row, 'input_sha256') !== createHash('sha256').update(rendered).digest('hex')) throw new Error('actual semantic revision/hash changed');}
    const jobs = await scalar(sql(SQL, 13)), memberships = await scalar(sql(SQL, 14)); if (jobs === 0n || memberships !== 1n) throw new Error('actual T1 collection or semantic queue was not retained');
    return {termRevisionSnapshots: terms, conceptRevisionSnapshots: concepts, actualRepresentations: representations, queuedJobs: jobs, dynamicSurvivorMemberships: memberships, providerCalls: 0, syntheticEmbeddingConfigurationOnly: true};
  } finally {await guard.close();}
}
