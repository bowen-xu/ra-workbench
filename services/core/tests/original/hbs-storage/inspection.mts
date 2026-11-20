// Original cfg(test) hbs_storage/inspection.rs: fixed SQL only, c54f796.
import assert from 'node:assert/strict';
import type {Connection} from '../../../src/storage/connection.mts';
import {allArrays} from '../../../src/storage/positional-sql.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {read as readSnapshot} from '../../../src/hbs-storage/index.mts';
import {OwnedTransaction} from '../../../src/hbs-storage/boundary.mts';
async function rows(db: Connection, table: string, sql: string, id: string): Promise<JsonValue> {
  const statement = await db.prepare(sql);
  try {const entries = await allArrays(statement, [id]), metadata = statement.columns; assert.ok(metadata); const columns = metadata.map(column => column.name);
    const data = entries.map(row => Object.fromEntries(columns.map((column, index) => {const cell = row[index]; let value: JsonValue;
      if (cell === null) value = null; else if (typeof cell === 'number') value = Number.isFinite(cell) ? cell : null; else if (typeof cell === 'bigint' || typeof cell === 'string') value = cell;
      else if (cell instanceof Uint8Array) value = {blobBytes: BigInt(cell.byteLength)}; else throw new Error('Invalid column type'); return [column, value];})));
    return {table, columns, rows: data};
  } finally {await statement.finalize();}
}
export async function read(db: Connection, kind: string, id: string): Promise<JsonValue> {
  const tx = await OwnedTransaction.begin(db);
  try {const snapshot = await readSnapshot(db, kind, id); let saved: JsonValue[], baseline: JsonValue[];
    if (kind === 'note') {saved = [await rows(db, 'note_pages', 'select * from note_pages where id=?1', id), await rows(db, 'note_blocks', 'select * from note_blocks where page_id=?1 order by position,id', id)]; baseline = [await rows(db, 'hbs_note_baselines', 'select * from hbs_note_baselines where page_id=?1', id)];}
    else if (kind === 'structured') {saved = [await rows(db, 'structured_resources', 'select id,kind,revision,content_json from structured_resources where id=?1', id)]; baseline = [await rows(db, 'structured_resources', 'select id,revision,baseline_json from structured_resources where id=?1', id)];}
    else if (kind === 'text') {saved = [await rows(db, 'hbs_text_documents', 'select id,revision,content from hbs_text_documents where id=?1', id)]; baseline = [await rows(db, 'hbs_text_documents', 'select id,revision,baseline from hbs_text_documents where id=?1', id)];}
    else throw new Error('MODEL_INVALID_KIND：未知文档类型');
    const preservation = await rows(db, 'hbs_preservations', "select * from hbs_preservations where kind||':'||resource_id=?1", `${kind}:${id}`);
    await tx.commit(); return {snapshot, storage: {S: saved, B: baseline, 'S′': [preservation]}};
  } finally {await tx[Symbol.asyncDispose]();}
}
