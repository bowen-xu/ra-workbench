import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/doi.rs. One admitted workflow over the same host, HTTP and Core owners.
import {isIP} from 'node:net';
import type {DoiHttpBodyV1, DoiHttpErrorV1, DoiPreviewInputV1, DoiPreviewOutcomeV1, DoiTranslationV1, MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {cleanDoi} from '../../../doi.mts';
import {RuntimePluginError} from '../../index.mts';
import {CatalogResources} from '../../literature-catalog/data.mts';
import {DoiResources} from '../../literature-doi/resources.mts';
import * as storage from '../../literature-doi/storage.mts';
import {ImportJobsResources} from '../../literature-import-jobs/resources.mts';
import {ImportJobsProgress} from '../../literature-import-jobs/failure.mts';
import {MetadataHttp} from '../../metadata-http.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
import {ownerError} from './import-jobs.mts';
import {completeDoi} from './doi/completion.mts';
export interface DoiStorage {readonly database: SharedDatabase; readonly resources: DoiResources; readonly jobs: ImportJobsResources; readonly catalog: CatalogResources}
interface Lookup {normalized: string; resolverAccept: string; publisherAccept: string; resolverLimit: bigint; publisherLimit: bigint; resolverOverride: URL | null}
export function previewDoi(owner: LiteratureTraceService, database: SharedDatabase, key: string, doi: string, itemId: string | null): Promise<MetadataPreviewV1> {return previewDoiUsing(owner, database, key, doi, itemId, null);}
/** Original development-data-only entry; its IPC exposure remains development gated. */
export function previewDoiFixture(owner: LiteratureTraceService, database: SharedDatabase, key: string, doi: string, itemId: string | null, resolver: URL): Promise<MetadataPreviewV1> {
  const host = resolver.hostname.replace(/^\[|\]$/gu, ''), family = isIP(host), loopback = family === 4 ? host.split('.')[0] === '127' : family === 6 && host === '::1';
  if (resolver.protocol !== 'http:' || !loopback || resolver.username !== '' || resolver.password !== '') throw LiteratureTraceService.error('invalid_input', 'DOI开发夹具只允许无认证的回环HTTP地址。');
  return previewDoiUsing(owner, database, key, doi, itemId, resolver);
}
async function previewDoiUsing(owner: LiteratureTraceService, database: SharedDatabase, key: string, doi: string, itemId: string | null, resolver: URL | null): Promise<MetadataPreviewV1> {
  const task = new OwnedTask(async () => {try {return {Ok: await doiOwned(owner, database, key, doi, itemId, resolver)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}});
  let result; try {result = await task.take();} catch {throw ImportJobsProgress.unknown('doi-owner').bind(LiteratureTraceService.error('storage_error', 'DOI操作结果未知，禁止自动重试。'));} if ('Err' in result) throw result.Err.package(key); return result.Ok;
}
async function doiStorage(owner: LiteratureTraceService, database: SharedDatabase, key: string): Promise<DoiStorage> {
  owner.available(); return doiBlock(async () => {
    const selected = await package_.acceptDoi(owner.catalog, key);
    try {return {database, resources: await DoiResources.load(owner.catalog, selected), jobs: await ImportJobsResources.load(owner.catalog, selected), catalog: await CatalogResources.load(owner.catalog, selected)};}
    catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause);}
  }, () => LiteratureTraceService.error('plugin_host_accept_failed', 'DOI固定资源核对任务未完成。'));
}
async function doiOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, doi: string, itemId: string | null, resolverOverride: URL | null): Promise<MetadataPreviewV1> {
  owner.available(); const operation = await owner.doiOperations.read();
  try {
    owner.available(); const data = await doiStorage(owner, database, key); if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
    const normalized = cleanDoi(doi)?.toLowerCase() ?? null, [started, instance] = await doiExchange(owner, key, null, {kind: 'start', rawInput: doi, normalizedDoi: normalized});
    if (started.status !== 'started') throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI准备阶段回复不匹配。'); if (normalized !== started.normalizedDoi) throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI准备身份未保持。');
    const [jobId, resultId] = await doiBlock(async () => {let db; try {db = await data.database.lock();} catch (cause) {throw ownerError(cause);} try {return await storage.createJob(db, data.jobs, started.sourceKind, started.normalizedDoi, doi);} finally {await db.close();}}, () => ImportJobsProgress.unknown('doi-header').bind(LiteratureTraceService.error('storage_error', 'DOI任务头结果未知，禁止自动重试。')));
    let translation: DoiTranslationV1;
    try {translation = await lookupDoi(owner, key, instance, {normalized: started.normalizedDoi, resolverAccept: started.resolverAccept, publisherAccept: started.publisherAccept, resolverLimit: started.resolverLimit, publisherLimit: started.publisherLimit, resolverOverride});}
    catch (cause) {
      if (!(cause instanceof NativeHostError)) throw cause;
      await doiBlock(async () => {let db; try {db = await data.database.lock();} catch (cause) {throw ownerError(cause);} try {await storage.failJob(db, data.jobs, data.resources, jobId, resultId, cause.message, started.finishStates);} finally {await db.close();}}, () => progress('doi-failure', jobId, resultId).bind(LiteratureTraceService.error('storage_error', 'DOI失败记录结果未知，禁止自动重试。')));
      const recorded = progress('lookup-failure-recorded', jobId, resultId); recorded.completedResultUpdates = 1n; recorded.outcome = 'returned'; throw recorded.bind(cause);
    }
    return await completeDoi(owner, {storage: data, key, instance, normalized: started.normalizedDoi, itemId, translation, jobId, resultId});
  } finally {operation.release();}
}
async function lookupDoi(owner: LiteratureTraceService, key: string, instance: string, policy: Lookup): Promise<DoiTranslationV1> {
  if (policy.resolverLimit === 0n || policy.resolverLimit > 4n * 1024n * 1024n || policy.publisherLimit === 0n || policy.publisherLimit > 2n * 1024n * 1024n || policy.resolverAccept === '' || policy.publisherAccept === '') throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI读取政策超出已授权边界。');
  let resolver: URL | null = null, client: MetadataHttp | null = null, resolverResult: SerdeResult<DoiHttpBodyV1, DoiHttpErrorV1> | undefined;
  try {resolver = policy.resolverOverride ?? new URL('https://doi.org/' + policy.normalized);} catch (cause) {resolverResult = {Err: {kind: 'invalidResolver', cause: String(cause)}};}
  try {
    if (resolver !== null) {try {client = MetadataHttp.new();} catch (cause) {resolverResult = {Err: {kind: 'client', cause: String(cause)}};} if (client !== null) resolverResult = await doiGet(owner, client, resolver, policy.resolverAccept, Number(policy.resolverLimit));}
    if (resolverResult === undefined) throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI读取缺少原 HTTP 结果。');
    const [translated] = await doiExchange(owner, key, instance, {kind: 'translate', normalizedDoi: policy.normalized, resolver: resolverResult, publisher: null});
    if (translated.status === 'translated') return translated.translation;
    if (translated.status !== 'needsPublisher') throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI译码回复不匹配。');
    if (client === null || resolver === null) throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI出版商读取缺少原请求。');
    const publisher = await doiGet(owner, client, resolver, policy.publisherAccept, Number(policy.publisherLimit));
    const [complete] = await doiExchange(owner, key, instance, {kind: 'translate', normalizedDoi: policy.normalized, resolver: resolverResult, publisher});
    if (complete.status !== 'translated') throw LiteratureTraceService.error('plugin_host_response_mismatch', 'DOI最终译码回复不匹配。'); return complete.translation;
  } finally {await client?.[Symbol.asyncDispose]();}
}
export async function doiGet(owner: LiteratureTraceService, client: MetadataHttp, url: URL, accept: string, limit: number): Promise<SerdeResult<DoiHttpBodyV1, DoiHttpErrorV1>> {
  owner.available();
  const response = await client.get(url, accept, limit, owner.stopped.signal); if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭DOI操作。'); return response;
}
async function doiExchange(owner: LiteratureTraceService, key: string, instance: string | null, input: DoiPreviewInputV1): Promise<readonly [DoiPreviewOutcomeV1, string]> {
  const slot = await owner.hostMutex.acquire(); let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {
      const host = instance === null ? await owner.ensureHost(key) : pinnedHost(owner, key, instance); before = host.requestIdentity(); owner.available(); const start = input.kind === 'start', expectedDoi = input.kind === 'start' ? input.normalizedDoi : null, publisher = input.kind === 'translate' && input.publisher !== null; let output;
      try {output = await host.catalogCall({kind: 'doiPreview', input}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭DOI准备。'); throw cause;}
      if (output.kind !== 'doiPreview') throw host.error('plugin_host_response_mismatch', 'DOI回复种类不匹配。'); const outcome = output.outcome;
      if (outcome.status === 'rejected') {if (start && outcome.code === 'invalid_input' || !start && outcome.code === 'connector_error') throw host.error(outcome.code, outcome.message); throw host.error('plugin_host_response_mismatch', 'DOI拒绝结果与阶段不匹配。');}
      const valid = start ? outcome.status === 'started' : outcome.status === 'translated' || !publisher && outcome.status === 'needsPublisher'; if (!valid) throw host.error('plugin_host_response_mismatch', 'DOI回复阶段不匹配。');
      if (outcome.status === 'started' && (expectedDoi !== outcome.normalizedDoi || outcome.resolverAccept === '' || outcome.publisherAccept === '' || outcome.resolverLimit === 0n || outcome.resolverLimit > 4n * 1024n * 1024n || outcome.publisherLimit === 0n || outcome.publisherLimit > 2n * 1024n * 1024n)) throw host.error('plugin_host_response_mismatch', 'DOI准备身份或读取边界不匹配。');
      const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', 'DOI回复缺少请求身份。'); result = {Ok: [outcome, identity[0]] as const} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
export function pinnedHost(owner: LiteratureTraceService, key: string, instance: string): NativeHost {
  const message = 'DOI获取期间原生实例已变化，此请求不会自动重放。', host = owner.host; if (host === null) throw LiteratureTraceService.error('plugin_host_instance_changed', message);
  if (host.packageKey() !== key || host.isFailed() || host.requestIdentity()?.[0] !== instance) {const error = LiteratureTraceService.error('plugin_host_instance_changed', message); error.instanceId = instance; throw error;} return host;
}
export function progress(phase: string, jobId: string, resultId: string): ImportJobsProgress {const value = new ImportJobsProgress(phase); value.jobId = jobId; value.resultId = resultId; value.headerCommitted = true; return value;}
export async function doiBlock<T>(work: () => Promise<T>, unknown: () => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await work()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw unknown();} if ('Err' in result) throw result.Err; return result.Ok;}
