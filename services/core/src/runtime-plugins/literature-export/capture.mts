// Original capture.rs. Short owned reads and mechanical SQLite ValueRef conversion.
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MAX_EXPORT_RECORDS, type ResearchExportSnapshotV1, type ResearchExportDatasetV1} from '@research-assistant/workbench-backend-sdk/research-export';
import {APPLICATION_VERSION} from '../../build-metadata.mts';
import type {Connection} from '../../storage/connection.mts';
import {ResearchExportError} from './index.mts';
import type {ResearchExportSql} from './resources.mts';
import type {ResearchExportManager} from './manager.mts';
export async function capture(db: Connection, sql: ResearchExportSql, manager: ResearchExportManager): Promise<ResearchExportSnapshotV1> {
  let exportedAt: string; try {const row = await db.get("select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], {rowMode: 'array'}); if (typeof row?.[0] !== 'string') throw new Error('InvalidColumnType(0,Text)'); exportedAt = row[0];} catch (cause) {throw new ResearchExportError('Database', cause);}
  const datasets: ResearchExportDatasetV1[] = []; let recordCount = 0n;
  for (const [name, statement] of sql.statements) {manager.checkCancelled(); const records = await queryDataset(db, statement, manager); recordCount = recordCount + BigInt(records.length) > 18446744073709551615n ? 18446744073709551615n : recordCount + BigInt(records.length); if (recordCount > BigInt(MAX_EXPORT_RECORDS)) throw new ResearchExportError('TooLarge'); datasets.push({name, records});}
  return {applicationVersion: APPLICATION_VERSION, exportedAt, datasets};
}
// The original ValueRef boundary must retain SQLite storage type and raw UTF-8 text bytes.
export type SqliteValueRef = {kind: 'null'} | {kind: 'integer'; value: bigint} | {kind: 'real'; value: number} | {kind: 'text' | 'blob'; bytes: Uint8Array};
async function queryDataset(db: Connection, sql: string, manager: ResearchExportManager): Promise<JsonValue[]> {
  let statement; try {statement = await db.prepare(sql); const columns: string[] = await statement.columnNames(), records: JsonValue[] = [];
    const rows = statement.queryRawRows([])[Symbol.asyncIterator](); try {for (;;) {let next; try {next = await rows.next();} catch (cause) {manager.checkCancelled(); throw cause;} if (next.done) break; const raw = next.value; let value: JsonValue | null = null, failure: unknown = null; try {const record: Record<string, JsonValue> = {}; for (let index = 0; index < columns.length; index++) {const column = columns[index]!, isJson = column.endsWith('_json'), name = isJson ? column.slice(0, -5) : column; try {record[snakeToCamel(name)] = sqliteValue(raw.getRef(index), isJson);} catch (cause) {throw Object.assign(new Error('FromSqlConversionFailure', {cause}), {column: index, sqlType: 'Text'});}} value = record;} catch (cause) {failure = cause;}
      manager.checkCancelled(); if (failure !== null) throw new ResearchExportError('Database', failure); records.push(value!); if (records.length > MAX_EXPORT_RECORDS) throw new ResearchExportError('TooLarge');
    }} finally {if (rows.return !== undefined) await rows.return().catch(() => {});} return records;
  } catch (cause) {if (cause instanceof ResearchExportError) throw cause; throw new ResearchExportError('Database', cause);} finally {if (statement !== undefined) await statement.finalize().catch(() => {});}
}
function sqliteValue(value: SqliteValueRef, isJson: boolean): JsonValue {if (value.kind === 'null') return null; if (value.kind === 'integer') return value.value; if (value.kind === 'real') return Number.isFinite(value.value) ? value.value : null; if (value.kind === 'text') {const text = new TextDecoder('utf-8', {fatal: false}).decode(value.bytes); return isJson ? decodeJsonValue(Buffer.from(text)) : text;} throw new Error('blob columns are not exportable');}
function snakeToCamel(value: string): string {let output = '', uppercase = false; for (const character of value) {if (character === '_') uppercase = true; else if (uppercase) {output += character.toUpperCase(); uppercase = false;} else output += character;} return output;}
