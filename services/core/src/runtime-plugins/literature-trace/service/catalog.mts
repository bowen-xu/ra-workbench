import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/catalog.rs. Same package, host and shutdown owner across all phases.
import type {CatalogInput, CatalogOutput, CatalogItem, CatalogRequest, CatalogItemRows, CatalogProjectionOutcome} from '@research-assistant/workbench-backend-sdk/catalog';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {CatalogResources, captureItems, captureTrashedItems, captureSelection, recheckSelection} from '../../literature-catalog/data.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
type Visibility = 'active' | 'trash';
async function worker<T>(run: () => Promise<T>, unknown: () => NativeHostError): Promise<T> {
  const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; throw cause;}});
  let result; try {result = await task.take();} catch {throw unknown();} if ('Err' in result) throw result.Err; return result.Ok;
}
export function catalog(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: CatalogRequest): Promise<readonly CatalogItem[]> {return catalogWithVisibility(owner, database, key, request, 'active');}
export async function listTrashedCatalog(owner: LiteratureTraceService, database: SharedDatabase, key: string, query: string | null): Promise<readonly CatalogItem[]> {
  try {for (const warning of await owner.purgeExpiredTrash(database, key)) console.error(`回收站到期清理警告：${warning}`);} catch (cause) {console.error(`回收站到期清理失败：${String(cause)}`);}
  return catalogWithVisibility(owner, database, key, {kind: 'list', query}, 'trash');
}
async function catalogWithVisibility(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: CatalogRequest, visibility: Visibility): Promise<readonly CatalogItem[]> {
  try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
  const resources = await worker(async () => {
    const selected = await package_.acceptCatalog(owner.catalog, key);
    try {return await (visibility === 'active' ? CatalogResources.load(owner.catalog, selected) : CatalogResources.loadTrash(owner.catalog, selected));} catch (cause) {throw traceRuntimeError(cause).package(key);}
  }, () => LiteratureTraceService.error('plugin_host_accept_failed', '文献目录包核对任务未完成。').package(key));
  if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献目录宿主。').package(key);
  const slot = await owner.hostMutex.acquire();
  try {
    try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
    let result;
    try {result = {Ok: await runCatalog(owner, key, database, request, resources, visibility)} as const;}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {throw (cause as NativeHostError).package(key);}
  } finally {slot.release();}
}
async function call(owner: LiteratureTraceService, host: NativeHost, input: CatalogInput): Promise<CatalogOutput> {
  try {return await host.catalogCall(input, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭文献插件。'); throw cause;}
}
async function runCatalog(owner: LiteratureTraceService, key: string, database: SharedDatabase, request: CatalogRequest, resources: CatalogResources, visibility: Visibility): Promise<readonly CatalogItem[]> {
  if (resources.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_response_mismatch', '目录资源不属于本次插件包。');
  const host = await owner.ensureHost(key, owner.stopped.signal); let expectedIds: readonly string[], items: readonly CatalogItemRows[];
  const onConnection = async <T,>(run: (db: Connection) => Promise<T>): Promise<T> => {
    let guard; try {guard = await database.lock();} catch (cause) {throw LiteratureTraceService.error('storage_error', String(cause));}
    try {try {return await run(guard.raw);} catch (cause) {if (cause instanceof PluginDataError) throw dataError(cause); throw cause;}} finally {await guard.close();}
  };
  if (request.kind === 'get') {
    expectedIds = [request.id];
    items = await worker(() => onConnection(db => itemRows(db, resources, expectedIds, visibility)), () => host.error('storage_error', '文献题录读取任务未完成。')).catch(cause => {throw bindError(host, cause);});
  } else {
    const planned = await call(owner, host, {kind: 'plan', request});
    if (planned.kind !== 'plan') throw host.error('plugin_host_response_mismatch', '文献目录查询阶段不匹配。');
    if (planned.plan.kind === 'get') throw host.error('plugin_host_response_mismatch', '列表请求不能替换成单项请求。');
    const selection = await worker(() => onConnection(db => captureSelection(db, resources.clone(), planned.plan)), () => host.error('storage_error', '文献目录选择读取任务未完成。')).catch(cause => {throw bindError(host, cause);});
    const selected = await call(owner, host, {kind: 'select', selection: selection.rows()});
    if (selected.kind !== 'selection') throw host.error('plugin_host_response_mismatch', '文献目录选择阶段不匹配。');
    expectedIds = selected.ids;
    items = await worker(() => onConnection(async db => {await recheckSelection(db, selection); return itemRows(db, resources, expectedIds, visibility);}), () => host.error('storage_error', '文献题录读取任务未完成。')).catch(cause => {throw bindError(host, cause);});
  }
  const projected = await call(owner, host, {kind: 'project', input: {request, items}});
  if (projected.kind !== 'projection') throw host.error('plugin_host_response_mismatch', '文献目录组装阶段不匹配。');
  if (!projectionIdsMatch(projected.outcome, expectedIds)) throw host.error('plugin_host_response_mismatch', '题录结果与本次捕获目标的身份、数量或顺序不匹配。');
  if (projected.outcome.kind === 'success') return projected.outcome.items; throw host.error('not_found', '找不到文献或附件');
}
function itemRows(db: Connection, resources: CatalogResources, ids: readonly string[], visibility: Visibility): Promise<CatalogItemRows[]> {return visibility === 'active' ? captureItems(db, resources, ids) : captureTrashedItems(db, resources, ids);}
export function projectionIdsMatch(outcome: CatalogProjectionOutcome, ids: readonly string[]): boolean {return outcome.kind === 'notFound' || outcome.items.length === ids.length && outcome.items.every((item, index) => item.id === ids[index]);}
function dataError(cause: PluginDataError): NativeHostError {const error = LiteratureTraceService.error(cause.code === 'plugin_data_snapshot_changed' ? cause.code : 'storage_error', `${cause.message}：${cause.safeCause}`); error.dataError = cause; return error;}
function bindError(host: NativeHost, error: NativeHostError): NativeHostError {const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
