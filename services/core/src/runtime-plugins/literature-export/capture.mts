// Original capture.rs. Short owned reads and mechanical SQLite ValueRef conversion.
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MAX_EXPORT_RECORDS, type ResearchExportSnapshotV1, type ResearchExportDatasetV1} from '@research-assistant/workbench-backend-sdk/research-export';
import {APPLICATION_VERSION} from '../../build-metadata.mts';
import type {Connection} from '../../storage/connection.mts';
import {ResearchExportError} from './index.mts';
import type {ResearchExportSql} from './resources.mts';
import type {ResearchExportManager} from './manager.mts';
export async function capture(db: Connection, sql: ResearchExportSql, manager: ResearchExportManager): Promise<ResearchExportSnapshotV1> {
  let exportedAt: string; try {const row = await db.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"), value = row === undefined ? undefined : Object.values(row)[0]; if (typeof value !== 'string') throw new Error('InvalidColumnType(0,Text)'); exportedAt = value;} catch (cause) {throw new ResearchExportError('Database', cause);}
  const datasets: ResearchExportDatasetV1[] = []; let recordCount = 0n;
  for (const [name, statement] of sql.statements) {manager.checkCancelled(); const records = await queryDataset(db, statement, manager); recordCount = recordCount + BigInt(records.length) > 18446744073709551615n ? 18446744073709551615n : recordCount + BigInt(records.length); if (recordCount > BigInt(MAX_EXPORT_RECORDS)) throw new ResearchExportError('TooLarge'); datasets.push({name, records});}
  return {applicationVersion: APPLICATION_VERSION, exportedAt, datasets};
}
// The original ValueRef boundary must retain SQLite storage type and raw UTF-8 text bytes.
export type SqliteValueRef = {kind: 'null'} | {kind: 'integer'; value: bigint} | {kind: 'real'; value: number} | {kind: 'text' | 'blob'; bytes: Uint8Array};
async function queryDataset(db: Connection, sql: string, manager: ResearchExportManager): Promise<JsonValue[]> {
  const mode = db.integerMode; db.configure('integerMode', 'bigint');
  let statement;
  try {
    statement = await db.prepare(sql);
    const columns = statement.columns;
    if (columns === undefined) throw new Error('ColumnMetadataUnavailable');
    const records: JsonValue[] = [];
    for (;;) {
      let row;
      try {row = await statement.get({rowMode: 'array'});} catch (cause) {manager.checkCancelled(); throw cause;}
      if (row === undefined) break;
      let converted: {ok: true; value: JsonValue} | {ok: false; error: unknown};
      try {
        if (!Array.isArray(row)) throw new Error('InvalidColumnType');
        converted = {ok: true, value: Object.fromEntries(columns.map((column, index) => {
          const isJson = column.name.endsWith('_json'), name = isJson ? column.name.slice(0, -5) : column.name;
          try {return [snakeToCamel(name), sqliteValue(valueRef(row[index]), isJson)];}
          catch (cause) {throw Object.assign(new Error('FromSqlConversionFailure', {cause}), {column: index, sqlType: 'Text'});}
        }))};
      } catch (cause) {converted = {ok: false, error: cause};}
      manager.checkCancelled();
      if (!converted.ok) throw new ResearchExportError('Database', converted.error);
      records.push(converted.value);
      if (records.length > MAX_EXPORT_RECORDS) throw new ResearchExportError('TooLarge');
    }
    return records;
  } catch (cause) {if (cause instanceof ResearchExportError) throw cause; throw new ResearchExportError('Database', cause);}
  finally {try {if (statement !== undefined) await statement.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}
}
/** BigInt mode preserves INTEGER versus REAL at the selected driver's value boundary. */
function valueRef(value: unknown): SqliteValueRef {
  if (value === null) return {kind: 'null'};
  if (typeof value === 'bigint') return {kind: 'integer', value};
  if (typeof value === 'number') return {kind: 'real', value};
  if (typeof value === 'string') return {kind: 'text', bytes: new TextEncoder().encode(value)};
  if (value instanceof Uint8Array) return {kind: 'blob', bytes: value};
  throw new Error('InvalidColumnType');
}
function sqliteValue(value: SqliteValueRef, isJson: boolean): JsonValue {if (value.kind === 'null') return null; if (value.kind === 'integer') return value.value; if (value.kind === 'real') return Number.isFinite(value.value) ? value.value : null; if (value.kind === 'text') {const text = new TextDecoder('utf-8', {fatal: false, ignoreBOM: true}).decode(value.bytes); return isJson ? decodeJsonValue(Buffer.from(text)) : text;} throw new Error('blob columns are not exportable');}
function snakeToCamel(value: string): string {let output = '', uppercase = false; for (const character of value) {if (character === '_') uppercase = true; else if (uppercase) {output += character.toUpperCase(); uppercase = false;} else output += character;} return output;}
