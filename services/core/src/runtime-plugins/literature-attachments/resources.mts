// Original literature_attachments/resources.rs; fixed SQL borrows the caller's connection.
import type {DataField, DataValue, DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, writeOnConnection, PluginDataError, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {SPECS, CONTENT_PATH} from './resources/specs.mts';
export const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true}, INTEGER: DataField = {dataType: 'integer', nullable: false}, REAL: DataField = {dataType: 'real', nullable: false};
export interface Spec {readonly key: string; readonly file: string; readonly id: string; readonly sha256: string; readonly access: 'read' | 'write'; readonly parameters: readonly DataField[]; readonly columns: readonly DataField[]; readonly policy: RowPolicy; readonly codecs: readonly ColumnCodec[]}
export class AttachmentResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AttachmentResources> {return AttachmentResources.loadSpecs(catalog, package_, SPECS);}
  static async loadAttach(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AttachmentResources> {return AttachmentResources.loadSpecs(catalog, package_, SPECS.filter(spec => ['active-parent', 'same-item-hash', 'insert', 'other-items', 'duplicate-insert'].includes(spec.key)));}
  static async loadContentPath(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AttachmentResources> {return AttachmentResources.loadSpecs(catalog, package_, [CONTENT_PATH]);}
  private static async loadSpecs(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, specs: readonly Spec[]): Promise<AttachmentResources> {
    const statements = new Map<string, AcceptedDataResource>();
    for (const spec of specs) statements.set(spec.key, await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/${spec.file}`, {id: spec.id, version: 1, sha256: spec.sha256, access: spec.access, parameters: [...spec.parameters], columns: [...spec.columns]}));
    return new AttachmentResources(package_.packageKey, statements);
  }
  clone(): AttachmentResources {return new AttachmentResources(this.key, new Map([...this.statements].map(([key, value]) => [key, value.clone()])));}
  packageKey(): string {return this.key;}
  private resource(key: string): AcceptedDataResource {const value = this.statements.get(key); if (value === undefined) throw this.shapeError(key); return value;}
  read(db: Connection, key: string, arguments_: DataValue[]): Promise<DataRows> {const spec = SPECS.find(spec => spec.key === key); if (spec === undefined) throw this.shapeError(key); const resource = this.resource(key); return readOnConnection(db, resource, call(resource, arguments_), spec.policy, spec.codecs);}
  write(db: Connection, key: string, arguments_: DataValue[]): Promise<bigint> {const resource = this.resource(key); return writeOnConnection(db, resource, call(resource, arguments_));}
  shapeError(key: string): PluginDataError {const cause = new PluginDataError('plugin_data_result_incompatible', '附件数据与固定契约不符。', this.key, this.statements.get(key)?.grant().id ?? `literature.attachments.${key}`, 1, 'read'); cause.safeCause = 'attachment_data_shape'; return cause;}
}
const call = (resource: AcceptedDataResource, arguments_: DataValue[]) => ({id: resource.grant().id, version: resource.grant().version, arguments: arguments_});
