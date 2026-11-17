// Original literature_reading_units/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS} from './resources/specs.mts';
export const T: DataField = {dataType: 'text', nullable: false}, N: DataField = {dataType: 'text', nullable: true}, I: DataField = {dataType: 'integer', nullable: false};
export class ReadingUnitResources {
  private constructor(private readonly key: string, private readonly resources: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReadingUnitResources> {
    const resources = new Map<string, AcceptedDataResource>();
    for (const spec of SPECS) resources.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/' + spec.file, {id: spec.id, version: 1, sha256: spec.sha, access: spec.access, parameters: [...spec.args], columns: [...spec.cols]}));
    return new ReadingUnitResources(package_.packageKey, resources);
  }
  clone(): ReadingUnitResources {return new ReadingUnitResources(this.key, new Map([...this.resources].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  resource(key: string): AcceptedDataResource {const value = this.resources.get(key); if (value === undefined) throw new Error('only fixed concept resource keys are used by the typed adapter'); return value;}
  read(db: Connection, key: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), policy, codecs);}
  write(tx: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeIn(tx, resource, call(resource, arguments_));}
}
export const call = (resource: AcceptedDataResource, arguments_: DataValue[]): DataCall => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});
