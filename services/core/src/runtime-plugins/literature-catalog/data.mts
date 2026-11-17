// Original literature_catalog/data.rs. Owned selectors keep no SQL guard during Native selection.
import {isDeepStrictEqual} from 'node:util';
import type {CatalogItemRows, CatalogQueryPlan, CatalogSelectionRows} from '@research-assistant/workbench-backend-sdk/catalog';
import type {DataCall, DataField, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection, field, PluginDataError, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import {loadTrash} from './data/trash.mts';
const MAIN: readonly ColumnCodec[] = ['String','String','String','String','OptionalI32','String','String','String','String','String','String','String','String','String','String','String','OptionalString','String','String','String','OptionalString'];
const TEXT: readonly ColumnCodec[] = ['String'];
export class ReadResource {
  constructor(readonly resource: AcceptedDataResource, readonly codecs: readonly ColumnCodec[], readonly policy: RowPolicy) {}
  clone(): ReadResource {return new ReadResource(this.resource.clone(), this.codecs, this.policy);}
  call(arguments_: DataValue[]): DataCall {return {id: this.resource.grant().id, version: this.resource.grant().version, arguments: arguments_};}
  read(connection: Connection, call: DataCall): Promise<DataRows> {return readOnConnection(connection, this.resource, call, this.policy, this.codecs);}
}
interface Resources {all: ReadResource; fts: ReadResource; year: ReadResource; main: ReadResource; creators: ReadResource; tags: ReadResource; attachments: ReadResource; projectIds: ReadResource; metadataSources: ReadResource}
export interface CatalogResources extends Resources {}
export class CatalogResources {
  private constructor(resources: Resources) {Object.assign(this, resources);}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<CatalogResources> {
    const string = () => field('String'), integer = (): DataField => ({dataType: 'integer', nullable: false});
    return new CatalogResources({
      all: await loadRead(catalog, package_, 'list-active-ids', '3ec08183330a92b659a197c379895122e25e3f9b738e0d530000376e4d836dfd', [], TEXT, 'all'),
      fts: await loadRead(catalog, package_, 'search-fts-ids', '81b5a90c24034e389c758e9e32e4843d9d2d92f423f628bfadb0e91f6722b4f0', [string()], TEXT, 'all'),
      year: await loadRead(catalog, package_, 'search-year-ids', '83b5ce091f263310a5833e0fc9fe38c326b02641eaf0f814184cc78583db7f9e', [integer()], TEXT, 'all'),
      main: await loadRead(catalog, package_, 'item-main', '073a1199d14bcde6a13b66959ae709c47a0670fd8d4e685b764f631033179e3b', [string(), integer()], MAIN, 'firstOptional'),
      creators: await loadRead(catalog, package_, 'item-creators', 'ae99a3aad759b4a7e7bcfde85ac6d635a5c2fb5682b0b990e442a5c5e58dc4cc', [string()], ['String','String','String','String'], 'all'),
      tags: await loadRead(catalog, package_, 'item-tags', '15f1c68e620d9d92d5480b6215bd3971a19c75dfb24b272fc01e81ae999faae8', [string()], TEXT, 'all'),
      attachments: await loadRead(catalog, package_, 'item-attachments', '4261557a932b7009b3afb2e2ac8f9f4fe42ba46c5647ef0e445cb08ebc8204a0', [string()], ['String','String','String','U64','String'], 'all'),
      projectIds: await loadRead(catalog, package_, 'item-project-ids', '97526c71337135fec5f15de3b8fe8e7ad9c7dea69185fb1d7dcab072731093ae', [string()], TEXT, 'all'),
      metadataSources: await loadRead(catalog, package_, 'item-metadata-sources', '04904bb234e0264de630549145007bb9a06b72e2ef43ff473aec3b5c0fabaf21', [string()], ['String','String','Bool'], 'all'),
    });
  }
  static loadTrash(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<CatalogResources> {return loadTrash(catalog, package_);}
  clone(): CatalogResources {return new CatalogResources(Object.fromEntries(Object.entries(this).map(([key, resource]) => [key, resource.clone()])) as Resources);}
  packageKey(): string {return this.all.resource.packageKey();}
}
export async function loadRead(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, name: string, sha256: string, parameters: DataField[], codecs: readonly ColumnCodec[], policy: RowPolicy): Promise<ReadResource> {
  return new ReadResource(await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/catalog-${name}.v1.sql`, {id: `literature.catalog.${name}`, version: 1, sha256, access: 'read', parameters, columns: codecs.map(field)}), codecs, policy);
}
interface SelectorRead {readonly resource: ReadResource; readonly call: DataCall}
export class PreparedCatalogSelection {
  constructor(readonly primary: SelectorRead, readonly year: SelectorRead | null, private readonly captured: CatalogSelectionRows) {}
  rows(): CatalogSelectionRows {return this.captured;}
}
export async function captureSelection(connection: Connection, resources: CatalogResources, plan: CatalogQueryPlan): Promise<PreparedCatalogSelection> {
  let primary: SelectorRead, year: SelectorRead | null;
  if (plan.kind === 'all') {primary = {resource: resources.all.clone(), call: resources.all.call([])}; year = null;}
  else if (plan.kind === 'search') {primary = {resource: resources.fts.clone(), call: resources.fts.call([{kind: 'text', value: plan.ftsQuery}])}; year = plan.year === null ? null : {resource: resources.year.clone(), call: resources.year.call([{kind: 'integer', value: BigInt(plan.year)}])};}
  else throw failure(resources.all.resource, 'validate', 'plugin_data_call_invalid', '目录选择只接受原列表查询计划。', 'catalog_selector_plan_required');
  return new PreparedCatalogSelection(primary, year, await readSelection(connection, primary, year));
}
export async function recheckSelection(connection: Connection, prepared: PreparedCatalogSelection): Promise<void> {
  const current = await readSelection(connection, prepared.primary, prepared.year), captured = prepared.rows();
  if (!isDeepStrictEqual(current, captured)) {const resource = !isDeepStrictEqual(current.primary, captured.primary) ? prepared.primary.resource.resource : (prepared.year ?? prepared.primary).resource.resource; throw failure(resource, 'recheck', 'plugin_data_snapshot_changed', '插件选择所依据的目录数据已变化；本次未读取条目。', 'catalog_selector_rows_changed');}
}
async function readSelection(connection: Connection, primary: SelectorRead, year: SelectorRead | null): Promise<CatalogSelectionRows> {
  const primaryRows = await primary.resource.read(connection, primary.call), yearRows = year === null ? null : await year.resource.read(connection, year.call); return {primary: primaryRows, year: yearRows};
}
export const captureItems = (connection: Connection, resources: CatalogResources, ids: readonly string[]) => captureItemsWithVisibility(connection, resources, ids, false);
export const captureTrashedItems = (connection: Connection, resources: CatalogResources, ids: readonly string[]) => captureItemsWithVisibility(connection, resources, ids, true);
async function captureItemsWithVisibility(connection: Connection, resources: CatalogResources, ids: readonly string[], includeHidden: boolean): Promise<CatalogItemRows[]> {
  const items: CatalogItemRows[] = [];
  for (const id of ids) {
    const main = await resources.main.read(connection, resources.main.call([{kind: 'text', value: id}, {kind: 'integer', value: includeHidden ? 1n : 0n}]));
    if (main.rows.length === 0) {items.push({main, related: null}); break;}
    const read = (resource: ReadResource) => resource.read(connection, resource.call([{kind: 'text', value: id}]));
    const creators = await read(resources.creators), tags = await read(resources.tags), attachments = await read(resources.attachments), projectIds = await read(resources.projectIds), metadataSources = await read(resources.metadataSources);
    items.push({main, related: {creators, tags, attachments, projectIds, metadataSources}});
  }
  return items;
}
function failure(resource: AcceptedDataResource, phase: string, code: string, message: string, cause: string): PluginDataError {const error = new PluginDataError(code, message, resource.packageKey(), resource.grant().id, resource.grant().version, phase); error.safeCause = cause; return error;}
