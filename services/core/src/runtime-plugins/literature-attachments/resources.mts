// Fixed content-path SQL grant retained for Docling PDF input lookup.
import type {DataField, DataValue, DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const TEXT: DataField = {dataType: 'text', nullable: false};
export const CAPABILITY_ID = 'literature.attachments';
const CONTENT_PATH = {key: 'content-path', file: 'attachment-content-path.v1.sql', id: `${CAPABILITY_ID}.content-path`, sha256: 'dedcc534e215b0847ca076a845ec07b7495aa1cadfc4caef39d92accba157785', access: 'read', parameters: [TEXT], columns: [TEXT], policy: 'firstOptional', codecs: ['String']} as const;
export class AttachmentResources {
  private constructor(private readonly key: string, private readonly statements: ReadonlyMap<string, AcceptedDataResource>) {}
  static async loadContentPath(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AttachmentResources> {
    const resource = await AcceptedDataResource.load(catalog, package_, undefined, `data/${CONTENT_PATH.file}`, {id: CONTENT_PATH.id, version: 1, sha256: CONTENT_PATH.sha256, access: CONTENT_PATH.access, parameters: [...CONTENT_PATH.parameters], columns: [...CONTENT_PATH.columns]});
    return new AttachmentResources(package_.packageKey, new Map([[CONTENT_PATH.key, resource]]));
  }
  packageKey(): string {return this.key;}
  read(db: Connection, key: string, arguments_: DataValue[]): Promise<DataRows> {
    const resource = this.statements.get(key); if (resource === undefined || key !== CONTENT_PATH.key) throw this.shapeError(key);
    return readOnConnection(db, resource, {id: resource.grant().id, version: resource.grant().version, arguments: arguments_}, CONTENT_PATH.policy, CONTENT_PATH.codecs);
  }
  shapeError(key: string): PluginDataError {const cause = new PluginDataError('plugin_data_result_incompatible', '附件数据与固定契约不符。', this.key, this.statements.get(key)?.grant().id ?? `${CAPABILITY_ID}.${key}`, 1, 'read'); cause.safeCause = 'attachment_data_shape'; return cause;}
}
