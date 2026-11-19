// Original nal_bootstrap/rows.rs. Mechanical decoding follows original row.get conversions.
import type {DataCall, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {PluginDataError, readOnConnection, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AcceptedDataResource} from '../data.mts';
import {CaptureError} from './error.mts';
export function call(resource: AcceptedDataResource, arguments_: readonly DataValue[]): DataCall {return {id: resource.grant().id, version: resource.grant().version, arguments: arguments_};}
export async function read(db: Connection, resource: AcceptedDataResource, arguments_: readonly DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {try {return await readOnConnection(db, resource, call(resource, arguments_), policy, codecs);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new CaptureError('data', cause);}}
export class Row {
  private index = 0;
  constructor(private readonly values: readonly DataValue[]) {}
  text(): string {const value = this.values[this.index++]; if (value?.kind !== 'text') throw new CaptureError('shape', 'text-column'); return value.value;}
  optionalText(): string | null {const value = this.values[this.index++]; if (value?.kind === 'text') return value.value; if (value?.kind === 'null') return null; throw new CaptureError('shape', 'optional-text-column');}
  integer(): bigint {const value = this.values[this.index++]; if (value?.kind !== 'integer') throw new CaptureError('shape', 'integer-column'); return value.value;}
  boolean(): boolean {return this.integer() !== 0n;}
}
