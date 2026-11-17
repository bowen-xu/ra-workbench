// Original literature_retrieval/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS} from './resources/specs.mts';
export const T: DataField = {dataType: 'text', nullable: false}, N: DataField = {dataType: 'text', nullable: true}, I: DataField = {dataType: 'integer', nullable: false}, NI: DataField = {dataType: 'integer', nullable: true}, R: DataField = {dataType: 'real', nullable: false}, NR: DataField = {dataType: 'real', nullable: true};
interface Observed {readonly key: string; readonly arguments: DataValue[]; readonly rows: DataRows}
export class ReadSet {readonly observations: Observed[] = [];}
export class RetrievalResources {
  private constructor(private readonly resources: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<RetrievalResources> {const resources = new Map<string, AcceptedDataResource>(); for (const spec of SPECS) resources.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/' + spec.file, {id: 'literature.concept-retrieval.' + spec.key, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: spec.codecs.map(field)})); return new RetrievalResources(resources);}
  clone(): RetrievalResources {return new RetrievalResources(new Map([...this.resources].map(([key, value]) => [key, value.clone()])));}
  resource(key: string): AcceptedDataResource {const value = this.resources.get(key); if (value === undefined) throw new Error('all fixed retrieval resources loaded together'); return value;}
  read(db: Connection, key: string, arguments_: DataValue[]): Promise<DataRows> {
    const spec = SPECS.find(spec => spec.key === key); if (spec === undefined) throw new Error('Core selects a fixed retrieval statement'); const resource = this.resource(key), call = {id: resource.grant().id, version: 1, arguments: arguments_};
    return ['definition-sources','usage-sources'].includes(key) ? readOnConnectionInOrder(db, resource, call, spec.policy, spec.codecs, [10,11,0,1,2,3,4,5,6,7,8,9]) : readOnConnection(db, resource, call, spec.policy, spec.codecs);
  }
  async capture(db: Connection, reads: ReadSet, key: string, arguments_: DataValue[]): Promise<DataRows> {const rows = await this.read(db, key, structuredClone(arguments_)); reads.observations.push({key, arguments: arguments_, rows: structuredClone(rows)}); return rows;}
  async recheck(db: Connection, reads: ReadSet): Promise<void> {for (const old of reads.observations) if (!isDeepStrictEqual(await this.read(db, old.key, structuredClone(old.arguments)), old.rows)) {const resource = this.resource(old.key), cause = new PluginDataError('plugin_data_snapshot_changed', '检索读取来源已变化，请重新预览。', resource.packageKey(), resource.grant().id, 1, 'recheck'); cause.safeCause = 'complete_read_set_changed'; throw cause;}}
  shapeError(key: string): PluginDataError {const resource = this.resource(key), cause = new PluginDataError('plugin_data_result_invalid', '检索数据格式与原声明不匹配。', resource.packageKey(), resource.grant().id, 1, 'decode'); cause.safeCause = 'fixed_row_shape_mismatch'; return cause;}
  async execute(db: Connection, key: string, values: readonly unknown[]): Promise<number> {const resource = this.resource(key); try {return Number((await db.run(resource.sql(), values)).changes);} catch (cause) {throw sqlFailure(resource, 'write', cause);}}
  mapRows<T>(db: Connection, key: string, arguments_: DataValue[], map: (values: readonly DataValue[]) => T): Promise<T[]> {const spec = SPECS.find(spec => spec.key === key); if (spec === undefined) throw new Error('Core selects a fixed retrieval statement'); const resource = this.resource(key); return readOnConnectionMapped(db, resource, {id: resource.grant().id, version: 1, arguments: arguments_}, spec.policy, spec.codecs, map);}
}
