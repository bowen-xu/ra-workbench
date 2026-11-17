// Original literature_catalog/commands.rs. Selected package receives finite observations only.
import type {CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import type {CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {catalog, listTrashedCatalog} from '../literature-trace/service/catalog.mts';
import {saveCatalog} from '../literature-trace/service/save.mts';
export function listRuntimeLiterature(store: AppStore, service: LiteratureTraceService, packageKey: string, query: string | null): Promise<readonly CatalogItem[]> {return catalog(service, store.sharedAgentConnection(), packageKey, {kind: 'list', query});}
export function listRuntimeTrashedLiterature(store: AppStore, service: LiteratureTraceService, packageKey: string, query: string | null): Promise<readonly CatalogItem[]> {return listTrashedCatalog(service, store.sharedAgentConnection(), packageKey, query);}
export async function getRuntimeLiteratureItem(store: AppStore, service: LiteratureTraceService, packageKey: string, id: string): Promise<CatalogItem> {const items = await catalog(service, store.sharedAgentConnection(), packageKey, {kind: 'get', id}); return items[0]!;}
export function saveRuntimeLiteratureItem(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: CatalogDraft): Promise<CatalogItem> {return saveCatalog(service, store.sharedAgentConnection(), packageKey, draft);}
