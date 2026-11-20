import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/save.rs. Caller abandonment never interrupts accepted SQL.
import type {CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {cleanDoi, normalizedDoi} from '../../../doi.mts';
import {CatalogResources} from '../../literature-catalog/data.mts';
import {SaveResources, SaveOutcome, persist, probeBegin} from '../../literature-catalog/save.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import * as package_ from '../../native/package.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {LiteratureTraceService} from '../service.mts';
import * as errors from './save/errors.mts';
async function worker<T>(run: () => Promise<T>, unknown: () => NativeHostError): Promise<T> {
  const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; throw cause;}});
  let result; try {result = await task.take();} catch {throw unknown();} if ('Err' in result) throw result.Err; return result.Ok;
}
interface SaveContext {readonly database: SharedDatabase; readonly draft: CatalogDraft; readonly writes: SaveResources; readonly reads: CatalogResources}
export async function saveCatalog(owner: LiteratureTraceService, database: SharedDatabase, key: string, draft: CatalogDraft): Promise<CatalogItem> {
  try {return await worker(() => saveOwned(owner, database, key, draft), () => errors.unknown('Core题录保存任务未能结算。').package(key));}
  catch (cause) {if (cause instanceof NativeHostError) {cause.packageKey = key; if (cause.saveOutcome === null) cause.saveOutcome = SaveOutcome.NotStarted;} throw cause;}
}
async function saveOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, draft: CatalogDraft): Promise<CatalogItem> {
  try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
  const [writes, reads] = await worker(async () => {
    const selected = await package_.acceptCatalogSave(owner.catalog, key);
    try {return [await SaveResources.load(owner.catalog, selected), await CatalogResources.load(owner.catalog, selected)] as const;} catch (cause) {throw traceRuntimeError(cause);}
  }, () => LiteratureTraceService.error('plugin_host_accept_failed', '题录保存资源核对任务未完成。'));
  if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。').package(key);
  const slot = owner.hostMutex.tryAcquire(); if (slot === null) throw LiteratureTraceService.error('plugin_host_busy', '文献原生实例已有在途请求。').package(key);
  try {
    try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
    let result;
    try {result = {Ok: await saveLocked(owner, key, {database, draft, writes, reads})} as const;}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; if (cause.saveOutcome === null) cause.saveOutcome = SaveOutcome.NotStarted; result = {Err: cause} as const;}
    return await owner.finishDomain(result);
  } finally {slot.release();}
}
async function saveLocked(owner: LiteratureTraceService, key: string, context: SaveContext): Promise<CatalogItem> {
  const {database, draft, writes, reads} = context;
  if (writes.packageKey() !== key || reads.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_response_mismatch', '保存资源不属于本次文献包。');
  const host = await owner.ensureHost(key);
  await worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw errors.ownerFailure(cause);}
    try {try {await probeBegin(guard);} catch (cause) {throw errors.storage(cause);}} finally {await guard.close();}
  }, () => errors.bind(host, errors.unknown('题录事务预检任务未完成。'))).catch(cause => {throw errors.bind(host, cause);});
  const display = cleanDoi(draft.doi) ?? draft.doi.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), expectedId = draft.id;
  let prepared;
  try {prepared = await host.catalogCall({kind: 'prepareSave', input: {doi: {display, normalized: normalizedDoi(display)}, draft}}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭题录保存。'); throw cause;}
  if (prepared.kind !== 'savePlan') throw host.error('plugin_host_response_mismatch', '题录保存准备阶段不匹配。');
  if (prepared.outcome.kind === 'rejected') throw errors.rejected(host, prepared.outcome.reason);
  const plan = prepared.outcome.plan; if (plan.item.id !== expectedId) throw host.error('plugin_host_response_mismatch', '保存计划替换了本次目标身份。');
  owner.available();
  const committed = await worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw errors.ownerFailure(cause);}
    try {try {return await persist(guard, writes, reads, plan);} catch (cause) {throw errors.storage(cause);}} finally {await guard.close();}
  }, () => errors.bind(host, errors.unknown('题录写入任务未能结算；不得自动重放。'))).catch(cause => {throw errors.bind(host, cause);});
  const outcome = SaveOutcome.Committed(committed.itemId); let projection;
  try {
    try {projection = await host.catalogCall({kind: 'project', input: {request: {kind: 'get', id: committed.itemId}, items: committed.items}}, 60_000, owner.stopped.signal);}
    catch (cause) {if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '题录已提交，关闭期间不再等待完整结果。'); throw cause;}
  } catch (cause) {if (cause instanceof NativeHostError) cause.saveOutcome = outcome; throw cause;}
  try {
    if (projection.kind === 'projection' && projection.outcome.kind === 'success' && projection.outcome.items.length === 1 && projection.outcome.items[0]?.id === committed.itemId) return projection.outcome.items[0];
    if (projection.kind === 'projection' && projection.outcome.kind === 'notFound') throw host.error('not_found', '找不到文献或附件');
    throw host.error('plugin_host_response_mismatch', '题录保存结果与本次身份不匹配。');
  } catch (cause) {if (cause instanceof NativeHostError) cause.saveOutcome = outcome; throw cause;}
}
