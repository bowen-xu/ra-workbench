import type {DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {DataCall} from '@research-assistant/workbench-backend-sdk/data';
import type {AcceptedDataResource} from '../../runtime-plugins/data.mts';
import type {Connection} from '../../storage/connection.mts';
import {failure, PluginDataError, prepareStatement, queryRowsMapped, sqlFailure, validateResult} from '../plugin-resources.mts';
import type {RowPolicy} from '../plugin-resources.mts';
export type {RowPolicy} from '../plugin-resources.mts';
export type ColumnCodec = 'String' | 'OptionalString' | 'OptionalI32' | 'OptionalI64' | 'I32' | 'I64' | 'U64' | 'Usize' | 'Bool' | 'F64Bits' | 'OptionalF32Bits';
export const ColumnCodec = {String: 'String', OptionalString: 'OptionalString', OptionalI32: 'OptionalI32', OptionalI64: 'OptionalI64',
  I32: 'I32', I64: 'I64', U64: 'U64', Usize: 'Usize', Bool: 'Bool', F64Bits: 'F64Bits', OptionalF32Bits: 'OptionalF32Bits'} as const;
export class MappedReadError<Mapping> extends Error {
  constructor(readonly kind: 'Data' | 'Mapping', readonly original: PluginDataError | Mapping) {super('MAPPED_READ_' + kind.toUpperCase());}
}
export function field(codec: ColumnCodec): DataField {
  return {dataType: ['String','OptionalString','F64Bits','OptionalF32Bits'].includes(codec) ? 'text' : 'integer',
    nullable: ['OptionalString','OptionalI32','OptionalI64','OptionalF32Bits'].includes(codec)};
}
export function decode(codec: ColumnCodec, value: unknown): DataValue {
  if (value === null && field(codec).nullable) return {kind: 'null', value: null};
  switch (codec) {
    case 'String': case 'OptionalString':
      if (typeof value !== 'string' || !value.isWellFormed()) throw new Error('invalid_column_type');
      return {kind: 'text', value};
    case 'F64Bits': case 'OptionalF32Bits': {
      if (typeof value !== 'bigint' && typeof value !== 'number') throw new Error('invalid_column_type');
      const bytes = Buffer.alloc(codec === 'F64Bits' ? 8 : 4);
      if (codec === 'F64Bits') bytes.writeDoubleBE(Number(value)); else bytes.writeFloatBE(Math.fround(Number(value)));
      return {kind: 'text', value: bytes.toString('hex')};
    }
    default: {
      if (typeof value !== 'bigint') throw new Error('invalid_column_type');
      if (codec === 'Bool') return {kind: 'integer', value: value === 0n ? 0n : 1n};
      if ((codec === 'I32' || codec === 'OptionalI32') && (value < -2147483648n || value > 2147483647n)) throw new Error('integral_value_out_of_range');
      if ((codec === 'U64' || codec === 'Usize') && value < 0n) throw new Error('integral_value_out_of_range');
      return {kind: 'integer', value};
    }
  }
}
export async function readOnConnection(connection: Connection, resource: AcceptedDataResource, call: DataCall, policy: RowPolicy,
  codecs: readonly ColumnCodec[]): Promise<DataRows> {return read(connection, resource, call, policy, codecs);}
export async function readOnConnectionInOrder(connection: Connection, resource: AcceptedDataResource, call: DataCall, policy: RowPolicy,
  codecs: readonly ColumnCodec[], order: readonly number[]): Promise<DataRows> {return read(connection, resource, call, policy, codecs, order);}
export async function readOnConnectionMapped<Value>(connection: Connection, resource: AcceptedDataResource, call: DataCall, policy: RowPolicy,
  codecs: readonly ColumnCodec[], map: (fields: readonly DataValue[]) => Value): Promise<Value[]> {
  const statement = await prepareStatement(connection, resource, call, 'read', false);
  const mode = connection.integerMode; connection.configure('integerMode', 'bigint');
  try {
    validateCodecs(resource, codecs);
    return await queryRowsMapped(statement, resource, call, policy, undefined,
      (value, index) => decodeForResource(resource, codecs, value, index), fields => {
        validateResult(resource, {kind: 'rows', value: {rows: [fields]}});
        try {return map(fields);} catch (cause) {throw new MappedReadError('Mapping', cause);}
      });
  } catch (cause) {if (cause instanceof PluginDataError) throw new MappedReadError('Data', cause); throw cause;}
  finally {await statement.finalize(); connection.configure('integerMode', mode);}
}
async function read(connection: Connection, resource: AcceptedDataResource, call: DataCall, policy: RowPolicy,
  codecs: readonly ColumnCodec[], order?: readonly number[]): Promise<DataRows> {
  const statement = await prepareStatement(connection, resource, call, 'read', false);
  const mode = connection.integerMode; connection.configure('integerMode', 'bigint');
  try {
    validateCodecs(resource, codecs); if (order) validateColumnOrder(resource, codecs.length, order);
    const rows = await queryRowsMapped(statement, resource, call, policy, order,
      (value, index) => decodeForResource(resource, codecs, value, index), values => values);
    const result: DataRows = {rows}; validateResult(resource, {kind: 'rows', value: result}); return result;
  } finally {await statement.finalize(); connection.configure('integerMode', mode);}
}
function decodeForResource(resource: AcceptedDataResource, codecs: readonly ColumnCodec[], value: unknown, index: number): DataValue {
  try {const codec = codecs[index]; if (!codec) throw new Error('invalid_column_index'); return decode(codec, value);}
  catch (cause) {throw sqlFailure(resource, 'read', cause);}
}
export function validateCodecs(resource: AcceptedDataResource, codecs: readonly ColumnCodec[]): void {
  const declared = resource.grant().columns;
  if (codecs.length !== declared.length || codecs.some((codec, index) => {
    const expected = declared[index]; const actual = field(codec); return !expected || actual.dataType !== expected.dataType || actual.nullable !== expected.nullable;
  })) {const error = failure(resource, 'validate', 'plugin_data_call_invalid', '数据操作的 Core 列转换与已授予契约不符。'); error.safeCause = 'column_codec_mismatch'; throw error;}
}
export function validateColumnOrder(resource: AcceptedDataResource, count: number, order: readonly number[]): void {
  const seen = new Set<number>();
  if (order.length !== count || order.some(index => {if (!Number.isSafeInteger(index) || index < 0 || index >= count || seen.has(index)) return true; seen.add(index); return false;})) {
    const error = failure(resource, 'validate', 'plugin_data_call_invalid', '数据操作的 Core 列转换顺序不是完整列排列。'); error.safeCause = 'column_order_mismatch'; throw error;
  }
}
