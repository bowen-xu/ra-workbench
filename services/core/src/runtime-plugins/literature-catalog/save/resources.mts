// Original literature_catalog/save/resources.rs; fixed original grants, no runtime SQL selection.
import type {DataCall, DataValue, DataField} from '@research-assistant/workbench-backend-sdk/data';
import {PluginDataError, readOnConnection, writeIn} from '../../../data-interface/plugin-resources.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
const T: DataField = {dataType: 'text', nullable: false}, N: DataField = {dataType: 'text', nullable: true}, I: DataField = {dataType: 'integer', nullable: false}, NI: DataField = {dataType: 'integer', nullable: true}, R: DataField = {dataType: 'real', nullable: false};
const SPECS = [
  ['itemUpsert','item-upsert','6f7ddffe61a35dbc2e66c8da2b50de4e79727a12fed70fd495c6073c163ed9f1','write',[T,T,T,T,NI,T,T,T,T,T,T,T,T,T,T,N],[]],
  ['creatorsDelete','creators-delete','13c62ed27d970e8e06ea6aace3c68ad17f888158c607f153c16301a76b4715df','write',[T],[]],
  ['creatorInsert','creator-insert','07bfe5f3af2af4c91c1b83ce58d4ebdc37f4997c7511727a854f17f983665c82','write',[T,T,T,T],[]],
  ['itemCreatorInsert','item-creator-insert','57faab3c1fe50d94067873eaf2f56911276ec2ebc2f50abada657997a6d27486','write',[T,T,T,I],[]],
  ['doiDelete','doi-delete','e54a1504c616dfe6a4579f9483e8bdf565af107be70b0e565ee32e66457fb1ea','write',[T],[]],
  ['doiInsert','doi-insert','1d4ee8d0fceff7d624015d0cec545275e71c41e9753649e27c9621a1b6fbfd5b','write',[T,T,T,T],[]],
  ['tagsDelete','tags-delete','2f5a3b6dcfa53d3fb0975b05c4cfbf18a910be8e626748cf3b9815a858891b6d','write',[T],[]],
  ['tagInsert','tag-insert','c213b388dda8117f5447ecf50a659cc800282efb6f10484c39b0ea892666e813','write',[T,T],[]],
  ['itemTagInsert','item-tag-insert','813c9e10e962e1dd198898f6bfeda78cdac1b182b6522d3ba43cf661044ea751','write',[T,T],[]],
  ['provenanceUpsert','provenance-upsert','5ca945be6d3f1dc220c0e5097af1d5e7883436be5ac25907015ce845d533e9bc','write',[T,T,T,I],[]],
  ['searchDelete','search-delete','715c7a5add6de4717ac9e65b14e27cfabe82ede482fda066a46ae900837ea9fe','write',[T],[]],
  ['searchInsert','search-insert','2b090db8c7abc5eaa72bfafdaf1ca5320a2347d6fc3adb1ed77e2b81824cc85f','write',[T],[]],
  ['duplicateDoiIds','duplicate-doi-ids','b82b95a3375089d1fd34387874d884796bd54d150d8342972354a22a6ae36c48','read',[T],[T]],
  ['duplicateTitleIds','duplicate-title-ids','47c4901a1491a88ae5de26fcff197a177165d824eaa3f3973d47ee9ffa7241d6','read',[T,T,NI],[T]],
  ['duplicateInsert','duplicate-insert','ebd0065d6ed08984a1bd96c02a4b8e4e20ef46a7a0416f6000a0da29ae1e167b','write',[T,T,T,T,R],[]],
] as const;
export class Resource {
  constructor(readonly accepted: AcceptedDataResource) {}
  parameterFailure(cause: string): PluginDataError {const error = new PluginDataError('plugin_data_arguments_incompatible', '插件数据参数不符合固定类型。', this.accepted.packageKey(), this.accepted.grant().id, this.accepted.grant().version, 'parameters'); error.safeCause = cause; return error;}
  private call(arguments_: DataValue[]): DataCall {return {id: this.accepted.grant().id, version: this.accepted.grant().version, arguments: arguments_};}
  async write(tx: Connection, arguments_: DataValue[]): Promise<void> {await writeIn(tx, this.accepted, this.call(arguments_));}
  async ids(tx: Connection, arguments_: DataValue[]): Promise<string[]> {
    const rows = await readOnConnection(tx, this.accepted, this.call(arguments_), 'all', ['String']);
    return rows.rows.map(row => {if (row[0]?.kind === 'text') return row[0].value; const error = new PluginDataError('plugin_data_result_incompatible', '插件数据结果不符合固定列类型。', this.accepted.packageKey(), this.accepted.grant().id, this.accepted.grant().version, 'read'); error.safeCause = 'catalog_save_candidate_shape'; throw error;});
  }
}
type ResourceSet = {[K in typeof SPECS[number][0]]: Resource};
export interface SaveResources extends ResourceSet {}
export class SaveResources {
  private constructor(resources: ResourceSet) {Object.assign(this, resources);}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<SaveResources> {
    const resources = {} as ResourceSet;
    for (const [key, name, sha256, access, parameters, columns] of SPECS) resources[key] = new Resource(await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/catalog-save-${name}.v1.sql`, {id: `literature.catalog-save.${name}`, version: 1, sha256, access, parameters: [...parameters], columns: [...columns]}));
    return new SaveResources(resources);
  }
  clone(): SaveResources {return new SaveResources(Object.fromEntries(Object.entries(this).map(([key, value]) => [key, new Resource(value.accepted.clone())])) as ResourceSet);}
  packageKey(): string {return this.itemUpsert.accepted.packageKey();}
}
