import {validateDataCallFor, validateDataResultFor} from '@research-assistant/workbench-backend-sdk/data';
import type {DataAccess, DataCall, DataResult, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {AcceptedDataResource} from '../runtime-plugins/data.mts';
import type {Connection} from '../storage/connection.mts';
import {OriginalSqlFailure} from './original-sql-failure.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
export {PreparedDataWrite} from './plugin-resources/prepared-write.mts';
export * from './plugin-resources/read-only.mts';
export type Statement = Awaited<ReturnType<Connection['prepare']>>;
export type RowPolicy = 'all' | 'firstOptional' | 'firstRequired';
export const RowPolicy = {All: 'all', FirstOptional: 'firstOptional', FirstRequired: 'firstRequired'} as const;
export class PluginDataError extends Error {
  safeCause: string; sqliteCode: string | undefined; sqliteExtendedCode: number | undefined;
  originalSqlFailure: OriginalSqlFailure | undefined;
  constructor(readonly code: string, message: string, readonly packageKey: string, readonly resourceId: string,
    readonly resourceVersion: number, readonly phase: string) {super(message); this.name = 'PluginDataError'; this.safeCause = code;}
  clone(): PluginDataError {
    const copy = new PluginDataError(this.code, this.message, this.packageKey, this.resourceId, this.resourceVersion, this.phase);
    copy.safeCause = this.safeCause; copy.sqliteCode = this.sqliteCode; copy.sqliteExtendedCode = this.sqliteExtendedCode;
    copy.originalSqlFailure = this.originalSqlFailure?.clone();
    return copy;
  }
  toJSON() {return {code: this.code, message: this.message, packageKey: this.packageKey, resourceId: this.resourceId,
    resourceVersion: this.resourceVersion, phase: this.phase, safeCause: this.safeCause,
    ...(this.sqliteCode === undefined ? {} : {sqliteCode: this.sqliteCode}),
    ...(this.sqliteExtendedCode === undefined ? {} : {sqliteExtendedCode: this.sqliteExtendedCode})};}
}
export class PreparedDataRead {
  private constructor(private readonly resource: AcceptedDataResource, private readonly call: DataCall, private readonly captured: DataRows) {}
  static async capture(transaction: Connection, resource: AcceptedDataResource, call: DataCall): Promise<PreparedDataRead> {
    return new PreparedDataRead(resource, call, await readIn(transaction, resource, call));
  }
  rows(): DataRows {return this.captured;}
  async recheckIn(transaction: Connection): Promise<CheckedDataRead> {
    if (!equalRows(await readIn(transaction, this.resource, this.call), this.captured)) throw failure(this.resource, 'recheck', 'plugin_data_snapshot_changed', '插件计算所依据的数据已变化；本次尚未提交。');
    return new CheckedDataRead(this.resource, transaction);
  }
}
export class CheckedDataRead {
  constructor(private readonly resource: AcceptedDataResource, private readonly transaction: Connection) {}
  execute(mutation: AcceptedDataResource, call: DataCall): Promise<bigint> {
    if (mutation.ownerId() !== this.resource.ownerId() || mutation.packageKey() !== this.resource.packageKey()) return Promise.reject(failure(mutation, 'authorize', 'plugin_data_binding_mismatch', '数据写入不属于本次已核对的插件包。'));
    return writeIn(this.transaction, mutation, call);
  }
}
export async function writeIn(transaction: Connection, resource: AcceptedDataResource, call: DataCall): Promise<bigint> {
  const result = await executeOnConnection(transaction, resource, call, 'write', true);
  if (result.kind !== 'affected') throw new Error('write adapter only returns affected rows'); return result.value;
}
export async function writeOnConnection(connection: Connection, resource: AcceptedDataResource, call: DataCall): Promise<bigint> {
  const result = await executeOnConnection(connection, resource, call, 'write', false);
  if (result.kind !== 'affected') throw new Error('write adapter only returns affected rows'); return result.value;
}
export async function readIn(connection: Connection, resource: AcceptedDataResource, call: DataCall): Promise<DataRows> {
  const result = await executeOnConnection(connection, resource, call, 'read', true);
  if (result.kind !== 'rows') throw new Error('read adapter only returns rows'); return result.value;
}
export async function executeOnConnection(connection: Connection, resource: AcceptedDataResource, call: DataCall,
  access: DataAccess, required: boolean): Promise<DataResult> {
  const statement = await prepareStatement(connection, resource, call, access, required);
  const mode = connection.integerMode; connection.configure('integerMode', 'bigint');
  try {
    const result: DataResult = access === 'write' ? await executeWrite(statement, resource, call)
      : {kind: 'rows', value: {rows: await queryRowsMapped(statement, resource, call, 'all', undefined,
        (value: unknown) => {const decoded = dataValue(value); if (!decoded) throw failure(resource, 'decode', 'plugin_data_result_invalid', '插件数据结果不是有效的 UTF-8 或有限数值。'); return decoded;}, fields => fields)}};
    validateResult(resource, result); return result;
  } finally {await statement.finalize(); connection.configure('integerMode', mode);}
}
export async function executeWrite(statement: Statement, resource: AcceptedDataResource, call: DataCall): Promise<DataResult> {
  try {const result = await statement.run(call.arguments.map(sqlValue)); return {kind: 'affected', value: BigInt(result.changes)};}
  catch (cause) {throw sqlFailure(resource, 'execute', cause);}
}
export async function prepareStatement(connection: Connection, resource: AcceptedDataResource, call: DataCall,
  access: DataAccess, required: boolean): Promise<Statement> {
  const invalid = () => failure(resource, 'validate', 'plugin_data_call_invalid', '数据操作的名称、版本、参数或读写种类与已授予契约不符。');
  if (resource.grant().access !== access) {const error = invalid(); error.safeCause = 'resource_access_mismatch'; throw error;}
  if (required && !connection.inTransaction) {const error = invalid(); error.safeCause = 'caller_transaction_missing'; throw error;}
  try {validateDataCallFor(call, resource.grant());} catch (cause) {const error = invalid(); error.safeCause = String(cause); throw error;}
  let statement: Statement;
  try {statement = await connection.prepare(resource.sql());} catch (cause) {throw sqlFailure(resource, 'prepare', cause);}
  if (statement.parameterCount !== resource.grant().parameters.length || statement.columns === undefined || statement.columns.length !== resource.grant().columns.length
    || statement.readonly !== (access === 'read')) {
    await statement.finalize(); throw failure(resource, 'prepare', 'plugin_data_statement_incompatible', '插件数据语句与已授予参数、列或读写种类不兼容。');
  }
  return statement;
}
export async function queryRowsMapped<Value>(statement: Statement, resource: AcceptedDataResource, call: DataCall,
  policy: RowPolicy, order: readonly number[] | undefined, decode: (value: unknown, index: number) => DataValue,
  map: (fields: DataValue[]) => Value): Promise<Value[]> {
  try {await statement.bind(call.arguments.map(sqlValue));} catch (cause) {throw sqlFailure(resource, 'query', cause);}
  const columnCount = resource.grant().columns.length;
  const decodeRow = (rawRow: unknown): Value => {
    if (!Array.isArray(rawRow)) throw sqlFailure(resource, 'read', new Error('invalid_column_type'));
    const fields: DataValue[] = Array.from({length: columnCount}, () => ({kind: 'null', value: null}));
    if (order === undefined) {
      for (let index = 0; index < columnCount; index++) fields[index] = decode(rawRow[index], index);
    } else {
      for (const index of order) fields[index] = decode(rawRow[index], index);
    }
    return map(fields);
  };
  const rows: Value[] = [];
  if (policy === 'all' && statement.allArrays !== undefined) {
    let rawRows: unknown[][];
    try {rawRows = await statement.allArrays();} catch (cause) {throw sqlFailure(resource, 'read', cause);}
    for (let index = 0; index < rawRows.length; index++) rows.push(decodeRow(rawRows[index]));
  } else {
    while (true) {
      let row: unknown;
      try {row = await statement.get({rowMode: 'array'});} catch (cause) {throw sqlFailure(resource, 'read', cause);}
      if (row === undefined) break;
      rows.push(decodeRow(row));
      if (policy === 'firstOptional' || policy === 'firstRequired') break;
    }
  }
  if (!rows.length && policy === 'firstRequired') throw sqlFailure(resource, 'read', new Error('query_returned_no_rows'));
  return rows;
}
export function validateResult(resource: AcceptedDataResource, result: DataResult): void {
  try {validateDataResultFor(result, resource.grant());} catch (cause) {const error = failure(resource, 'decode', 'plugin_data_result_invalid', '插件数据结果与已授予契约不符。'); error.safeCause = String(cause); throw error;}
}
export function sqlValue(value: DataValue): string | number | bigint | Buffer | null {
  switch (value.kind) {case 'null': return null; case 'blob': return Buffer.from(value.value); default: return value.value;}
}
export function dataValue(value: unknown): DataValue | undefined {
  if (value === null) return {kind: 'null', value: null};
  if (typeof value === 'bigint') return {kind: 'integer', value};
  if (typeof value === 'number' && Number.isFinite(value)) return {kind: 'real', value};
  if (typeof value === 'string' && value.isWellFormed()) return {kind: 'text', value};
  if (Buffer.isBuffer(value)) return {kind: 'blob', value: [...value]};
  return undefined;
}
export function failure(resource: AcceptedDataResource, phase: string, code: string, message: string): PluginDataError {
  return new PluginDataError(code, message, resource.packageKey(), resource.grant().id, resource.grant().version, phase);
}
export function sqlFailure(resource: AcceptedDataResource, phase: string, cause: unknown): PluginDataError {
  const error = failure(resource, phase, 'plugin_data_sql_failed', '插件数据操作失败；当前事务由原 Core 调用方处理。');
  if (cause instanceof Error) error.originalSqlFailure = OriginalSqlFailure.capture(cause);
  const sql = SafeDatabaseError.sql(phase, cause);
  if (sql.sqliteCode !== null) {
    error.sqliteCode = sql.sqliteCode; error.safeCause = sql.sqliteCode;
    if (sql.sqliteExtendedCode !== null) error.sqliteExtendedCode = sql.sqliteExtendedCode;
  }
  const known = new Set(['multiple_statements','invalid_query','parameter_count_mismatch','invalid_parameter_name','invalid_column_type',
    'invalid_column_index','integral_value_out_of_range','column_conversion_failed','invalid_utf8','query_returned_no_rows']);
  if (!error.sqliteCode) error.safeCause = cause instanceof Error && known.has(cause.message) ? cause.message : 'statement_failed';
  return error;
}
function equalRows(left: DataRows, right: DataRows): boolean {
  return left.rows.length === right.rows.length && left.rows.every((row, index) => {
    const other = right.rows[index]; return other !== undefined && row.length === other.length && row.every((cell, column) => {
      const value = other[column]; if (!value || cell.kind !== value.kind) return false;
      if (cell.kind === 'blob' && value.kind === 'blob') return cell.value.length === value.value.length && cell.value.every((byte, index) => byte === value.value[index]);
      return cell.value === value.value;
    });
  });
}
