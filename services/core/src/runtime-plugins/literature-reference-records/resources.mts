// Original literature_reference_records/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS} from './resources/specs.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false}, OPTIONAL_INTEGER: DataField = {dataType: 'integer', nullable: true}, REAL: DataField = {dataType: 'real', nullable: false};
export class ReferenceResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReferenceResources> {const statements = new Map<string, AcceptedDataResource>(); for (const spec of SPECS) statements.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/reference-records-' + spec.key + '.v1.sql', {id: 'literature.reference-records.' + spec.key, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: [...spec.columns]})); return new ReferenceResources(package_.packageKey, statements);}
  clone(): ReferenceResources {return new ReferenceResources(this.key, new Map([...this.statements].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  resource(key: string): AcceptedDataResource {const resource = this.statements.get(key); if (resource === undefined) throw this.shapeError(key); return resource;}
  shapeError(key: string): PluginDataError {const cause = new PluginDataError('plugin_data_result_incompatible', '参考记录数据与固定契约不符。', this.key, 'literature.reference-records.' + key, 1, 'read'); cause.safeCause = 'reference_record_data_shape'; return cause;}
  read(db: Connection, key: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), policy, codecs);}
  write(tx: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeIn(tx, resource, call(resource, arguments_));}
  record(db: Connection, id: string): Promise<DataRows> {const resource = this.resource('record'); return readOnConnectionInOrder(db, resource, call(resource, [{kind: 'text', value: id}]), 'firstOptional', ['String','String','String','String','String','String','String','OptionalString','String','OptionalString','String','OptionalString','String','I64','String','String'], [0,1,2,3,5,6,7,8,9,10,11,12,13,14,15,4]);}

}
export const call = (resource: AcceptedDataResource, arguments_: DataValue[]): DataCall => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});
