// Original literature_metadata/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS as SCALAR} from './resources/scalar.mts';
import {SPECS as METADATA} from './resources/metadata.mts';
import {SPECS as REUSED} from './resources/reused.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false}, OPTIONAL_INTEGER: DataField = {dataType: 'integer', nullable: true}, REAL: DataField = {dataType: 'real', nullable: false};
export class MetadataResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<MetadataResources> {const statements = new Map<string, AcceptedDataResource>(); await loadFixed(catalog, package_, 'metadata', 'literature.metadata', SCALAR, statements);
    await loadFixed(catalog, package_, 'metadata', 'literature.metadata', METADATA, statements);
    await loadFixed(catalog, package_, 'catalog-save', 'literature.catalog-save', REUSED, statements); return new MetadataResources(package_.packageKey, statements);}
  clone(): MetadataResources {return new MetadataResources(this.key, new Map([...this.statements].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  resource(key: string): AcceptedDataResource {const resource = this.statements.get(key); if (resource === undefined) {const cause = new PluginDataError('plugin_data_resource_unavailable', '元数据固定资源不可用。', this.key, 'literature.metadata.' + key, 1, 'resource'); cause.safeCause = 'metadata_resource_not_granted'; throw cause;} return resource;}
  read(db: Connection, key: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), policy, codecs);}
  writeIn(tx: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeIn(tx, resource, call(resource, arguments_));}
  writeOnConnection(db: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeOnConnection(db, resource, call(resource, arguments_));}
}
export const call = (resource: AcceptedDataResource, arguments_: DataValue[]): DataCall => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});

interface Spec {readonly key: string; readonly sha256: string; readonly access: 'read' | 'write'; readonly parameters: readonly DataField[]; readonly columns: readonly DataField[]}
async function loadFixed(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, pathPrefix: string, idPrefix: string, specs: readonly Spec[], statements: Map<string, AcceptedDataResource>): Promise<void> {for (const spec of specs) statements.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/' + pathPrefix + '-' + spec.key + '.v1.sql', {id: idPrefix + '.' + spec.key, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: [...spec.columns]}));}
