// Original literature_catalog/data/trash.rs; only selectors change, main/related ABI is retained.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {CatalogResources, loadRead} from '../data.mts';
export async function loadTrash(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<CatalogResources> {
  const resources = await CatalogResources.load(catalog, package_);
  resources.all = await loadRead(catalog, package_, 'list-trash-ids', '8652c340e4f3e0225715ac1fe4c0e6fe56f350dff73a9ba37519b1c197ff5c03', [], ['String'], 'all');
  resources.fts = await loadRead(catalog, package_, 'search-trash-fts-ids', '3179438c63c096a9f350d8a0406beb47b0b4583908262b90f584c95457e364b4', [{dataType: 'text', nullable: false}], ['String'], 'all');
  resources.year = await loadRead(catalog, package_, 'search-trash-year-ids', 'b6c170fd83e41d52603f785002610bb8c791b6afbc7497304452ab0233f75822', [{dataType: 'integer', nullable: false}], ['String'], 'all'); return resources;
}
