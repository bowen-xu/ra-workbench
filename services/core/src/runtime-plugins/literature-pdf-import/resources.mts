// Original literature_pdf_import/resources.rs, Workbench c54f796. Fixed grants retain the caller's transaction and conversion order.
import {isDeepStrictEqual} from 'node:util';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, readOnConnectionInOrder, readOnConnectionMapped, writeIn, writeOnConnection, field, sqlFailure, PluginDataError, type RowPolicy, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS} from './resources/specs.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false}, OPTIONAL_INTEGER: DataField = {dataType: 'integer', nullable: true}, REAL: DataField = {dataType: 'real', nullable: false};
export class PdfImportResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<PdfImportResources> {const statements = new Map<string, AcceptedDataResource>(); for (const spec of SPECS) statements.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/pdf-import-' + spec.key + '.v1.sql', {id: 'literature.pdf-import.' + spec.key, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: [...spec.columns]})); return new PdfImportResources(package_.packageKey, statements);}
  clone(): PdfImportResources {return new PdfImportResources(this.key, new Map([...this.statements].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  resource(key: string): AcceptedDataResource {const resource = this.statements.get(key); if (resource === undefined) {const cause = new PluginDataError('plugin_data_resource_unavailable', 'PDF导入固定资源不可用。', this.key, 'literature.pdf-import.' + key, 1, 'resource'); cause.safeCause = 'pdf_import_resource_not_granted'; throw cause;} return resource;}
  read(db: Connection, key: string, arguments_: DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), policy, codecs);}
  writeIn(tx: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeIn(tx, resource, call(resource, arguments_));}
  write(db: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeOnConnection(db, resource, call(resource, arguments_));}
}
export const call = (resource: AcceptedDataResource, arguments_: DataValue[]): DataCall => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});
