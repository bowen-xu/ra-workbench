// Complete original duplicate_review_check/readback.rs: confidence observations stay f64 bits.
import type {AppStore} from '../../../storage/index.mts'; import type {Connection} from '../../../storage/connection.mts';
import {F64BitsV1, DuplicateCandidateSerde, type DuplicateCandidate, type MergeOperation} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {requiredRow, readText, readOptionalText, readInteger} from '../../../notes/sql-values.mts';
import {equal, arrayText} from '../duplicate-merge-check/values.mts'; import * as fixture from './fixture.mts';
import {reviewReadback as SQL, sql} from '../duplicate-merge-check/source-sql.mts';
async function rows(db: Connection, query: string): Promise<JsonValue[]> {
  const statement = await db.prepare(query), names = Array.from({length: statement.columnCount()}, (_, i) => statement.columnName(i)), cursor = await statement.query([]), output: JsonValue[] = [];
  try {for (;;) {const row = await cursor.next(); if (row === null) break; const object: Record<string, JsonValue> = {}; for (const [index, name] of names.entries()) {const cell = row.getRef(index); switch (cell.kind) {case 'Null': object[name] = null; break; case 'Integer': object[name] = cell.value; break; case 'Text': object[name] = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(cell.value); break; default: throw new Error('unexpected non-text/non-integer synthetic snapshot column');}} output.push(object);} return output;} finally {await cursor.close(); await statement.finalize();}
}
export async function snapshot(store: AppStore): Promise<JsonValue> {
  const guard = await store.connection(); try {const db = guard.raw, candidates: JsonValue[] = [], statement = await db.prepare(sql(SQL, 0)), cursor = await statement.query([]);
    try {for (;;) {const row = await cursor.next(); if (row === null) break;
      const textAt = (index: number, optional = false): string | null => {const cell = row.getRef(index); if (optional && cell.kind === 'Null') return null; if (cell.kind !== 'Text') throw new Error('invalid original TEXT column'); return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(cell.value);};
      const confidence = row.getRef(4); if (confidence.kind !== 'Real' && confidence.kind !== 'Integer') throw new Error('invalid original REAL column');
      candidates.push({id: textAt(0), leftItemId: textAt(1), rightItemId: textAt(2), reason: textAt(3), confidenceBits: F64BitsV1.fromF64(Number(confidence.value)).asString(), decision: textAt(5, true), createdAt: textAt(6), decidedAt: textAt(7, true)});
    }} finally {await cursor.close(); await statement.finalize();}
    return {bibliographicItems: await rows(db, sql(SQL, 1)), duplicateCandidates: candidates, mergeOperations: await rows(db, sql(SQL, 2)), syntheticEffects: await rows(db, sql(SQL, 3)), notePage: await rows(db, sql(SQL, 4)), noteBlocks: await rows(db, sql(SQL, 5)), noteRevisions: await rows(db, sql(SQL, 6)), syntheticTriggers: await rows(db, sql(SQL, 7))};
  } finally {await guard.close();}
}
export async function assertNote(store: AppStore, expected: JsonValue): Promise<void> {if (!equal(await fixture.note(store), expected)) throw new Error('duplicate review changed the Core note or left its SQL connection unsettled'); const guard = await store.connection(); try {if (guard.raw.inTransaction) throw new Error('duplicate review changed the Core note or left its SQL connection unsettled');} finally {await guard.close();}}
export async function decision(store: AppStore, id: string): Promise<JsonValue> {const guard = await store.connection(); try {const row = await requiredRow(guard.raw, sql(SQL, 8), [id]); return {decision: readOptionalText(row, 'decision'), decidedAt: readOptionalText(row, 'decided_at'), effects: readInteger(row, Object.keys(row)[2])};} finally {await guard.close();}}
// Never deserialize public numeric JSON to recover confidence; retain its original encoded text.
export function candidates(items: readonly DuplicateCandidate[]): JsonValue {return {publicJson: arrayText(DuplicateCandidateSerde, items), ids: items.map(item => item.id), confidenceBits: items.map(item => F64BitsV1.fromF64(item.confidence).asString())};}
export function assertCandidates(items: readonly DuplicateCandidate[], expected: readonly (readonly [string, number])[]): void {
  if (items.length !== expected.length) throw new Error('synthetic candidate result count changed'); for (const [index, item] of items.entries()) {const [id, confidence] = expected[index]; if (item.id !== id || item.leftItemId !== 'duplicate-left' || item.leftTitle !== 'Synthetic duplicate left' || item.rightItemId !== 'duplicate-right' || item.rightTitle !== 'Synthetic duplicate right' || item.reason !== 'doi' || F64BitsV1.fromF64(item.confidence).asString() !== F64BitsV1.fromF64(confidence).asString()) throw new Error(`synthetic candidate full DTO or f64 bits changed for ${id}`);}
}
export function assertHistory(items: readonly MergeOperation[], ids: readonly string[]): void {
  if (!equal(items.map(item => item.id), ids)) throw new Error('applied/archived/trash history order changed');
  for (const item of items) {let right: string, title: string, time: string; switch (item.id) {case 'history-active': right = 'duplicate-right'; title = 'Synthetic duplicate right'; time = '2026-11-05T00:00:03Z'; break; case 'history-archived': right = 'duplicate-archived'; title = 'Synthetic archived endpoint'; time = '2026-11-05T00:00:04Z'; break; case 'history-trashed': right = 'duplicate-trashed'; title = 'Synthetic trashed endpoint'; time = '2026-11-05T00:00:05Z'; break; default: throw new Error('unexpected synthetic merge history identity');}
    if (item.survivorItemId !== 'duplicate-left' || item.survivorTitle !== 'Synthetic duplicate left' || item.mergedItemId !== right || item.mergedTitle !== title || item.state !== 'applied' || item.createdAt !== time) throw new Error('synthetic merge history lost one of its original seven fields');
  }
}
