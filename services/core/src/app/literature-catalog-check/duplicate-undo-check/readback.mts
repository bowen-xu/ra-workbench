// Complete original duplicate_undo_check/readback.rs: full optional deltas and fixed SQL snapshot.
import type {AppStore} from '../../../storage/index.mts'; import type {Connection} from '../../../storage/connection.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import {requiredRow, readText, readInteger, readOptionalText} from '../../../notes/sql-values.mts';
import {equal, field, integer} from '../duplicate-merge-check/values.mts'; import * as fixture from './fixture.mts';
import {undoReadback as SQL, undoViews, sql} from '../duplicate-merge-check/source-sql.mts';
async function rows(db: Connection, query: string): Promise<JsonValue[]> {
  const statement = await db.prepare(query), names = Array.from({length: statement.columnCount()}, (_, i) => statement.columnName(i)), cursor = await statement.query([]), output: JsonValue[] = [];
  try {for (;;) {const row = await cursor.next(); if (row === null) break; const object: Record<string, JsonValue> = {}; for (const [index, name] of names.entries()) {const cell = row.getRef(index); switch (cell.kind) {case 'Null': object[name] = null; break; case 'Integer': object[name] = cell.value; break; case 'Real': object[name] = {f64Bits: F64BitsV1.fromF64(cell.value).asString()}; break; case 'Text': object[name] = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(cell.value); break; case 'Blob': throw new Error('unexpected blob in fixed undo projection');}} output.push(object);} return output;} finally {await cursor.close(); await statement.finalize();}
}
export async function snapshot(store: AppStore): Promise<JsonValue> {const guard = await store.connection(); try {const result: Record<string, JsonValue> = {}; for (const [name, query] of undoViews) result[name] = await rows(guard.raw, query); return result;} finally {await guard.close();}}
export async function assertNote(store: AppStore, expected: JsonValue): Promise<void> {if (!equal(await fixture.note(store), expected)) throw new Error('undo changed the Core note document or left SQL unsettled'); const guard = await store.connection(); try {if (guard.raw.inTransaction) throw new Error('undo changed the Core note document or left SQL unsettled');} finally {await guard.close();}}
export async function assertSuccess(store: AppStore, c: fixture.Case, before: JsonValue): Promise<JsonValue> {
  const guard = await store.connection(); try {const db = guard.raw;
    for (const [table, column, id] of [['source_anchors', 'id', c.identity('anchor')], ['attachments', 'id', c.identity('attachment')], ['reading_states', 'attachment_id', c.identity('attachment')], ['identifiers', 'id', c.identity('identifier')]]) {if (readText(await requiredRow(db, `select item_id from ${table} where ${column}=?1`, [id]), 'item_id') !== c.source) throw new Error(`undo did not restore ${table}`);}
    const settled = await requiredRow(db, sql(SQL, 30), [c.id, c.snapshot.candidateId, c.source]), values = Object.values(settled);
    if (values[0] !== 'undone' || typeof values[1] !== 'string' || values[1] === '' || values[2] !== null || values[3] !== null || values[4] !== null) throw new Error('undo did not settle history/candidate/archive at original values');
    for (const [table, column, id] of [['project_items', 'project_id', c.identity('project')], ['item_tags', 'tag_id', c.identity('tag')], ['metadata_provenance', 'item_id', c.survivor]]) {const row = await requiredRow(db, `select count(*) from ${table} where ${column}=?1`, [id]); if (readInteger(row, Object.keys(row)[0]) !== 0n) throw new Error('undo retained an added project/tag/provenance row');}
    const scalar = async (query: string, id: string): Promise<bigint> => {const row = await requiredRow(db, query, [id]); return readInteger(row, Object.keys(row)[0]);};
    const members = await scalar(sql(SQL, 32), c.survivor), assignments = await scalar(sql(SQL, 33), c.survivor), statement = await scalar(sql(SQL, 34), c.identity('statement-added')), annotation = await scalar(sql(SQL, 35), c.identity('annotation'));
    const classChanged = c.mode !== 'NoClassification', nalChanged = c.mode === 'Full';
    if (members !== (classChanged ? 1n : 2n) || assignments !== BigInt(!classChanged) || statement !== BigInt(!nalChanged) || annotation !== BigInt(!nalChanged)) throw new Error('undo violated optional classification/NAL branches or their full-row deltas');
    const source = readText(await requiredRow(db, sql(SQL, 36), [fixture.NOTE]), 'paper_id_snapshot'), title = readText(await requiredRow(db, sql(SQL, 37), [c.source]), 'title'), label = readText(await requiredRow(db, sql(SQL, 38), [fixture.NOTE]), 'source_label'), metadata = readText(await requiredRow(db, sql(SQL, 39), [fixture.NOTE]), 'search_text');
    if (source !== c.source || label !== title || !metadata.includes(title)) throw new Error('undo did not update the original Core note derived source projections');
    for (const id of [c.survivor, c.source]) if (await scalar(sql(SQL, 40), id) !== 1n) throw new Error('undo did not rebuild each original literature search row');
  } finally {await guard.close();}
  const after = await snapshot(store); for (const [name, changed] of [['collectionRevision', c.mode !== 'NoClassification'], ['nalRevision', c.mode === 'Full']] as const) {const old = integer(field(before, name, 0, 'revision')); if (integer(field(after, name, 0, 'revision')) !== old + BigInt(changed)) throw new Error('undo optional state revision increment changed');} return after;
}
