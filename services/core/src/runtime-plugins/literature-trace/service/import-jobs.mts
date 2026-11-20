import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/import_jobs.rs. The same host guard spans Native and original SQL.
import {traceError} from '../service-error.mts';
import {RuntimePluginError} from '../../index.mts';
import type {ImportJobsRequestV1, ImportJobsResultV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import {DataError} from '../../../data-interface/error.mts';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {CatalogResources} from '../../literature-catalog/data.mts';
import {SaveResources} from '../../literature-catalog/save.mts';
import {ImportJobsProgress} from '../../literature-import-jobs/failure.mts';
import {ImportJobsResources} from '../../literature-import-jobs/resources.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
import {runImportJobs} from './import-jobs/run.mts';
export interface ImportStorage {readonly database: SharedDatabase; readonly resources: ImportJobsResources; readonly save: readonly [SaveResources, CatalogResources] | null}
export async function worker<T>(run: () => Promise<T>, unknown: () => NativeHostError): Promise<T> {
  const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; throw cause;}});
  let result; try {result = await task.take();} catch {throw unknown();} if ('Err' in result) throw result.Err; return result.Ok;
}
export async function applyImportJobs(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ImportJobsRequestV1): Promise<ImportJobsResultV1> {
  try {return await worker(() => importJobsOwned(owner, database, key, request), () => ImportJobsProgress.unknown('owner').bind(traceError('storage_error', '导入操作结果未知，禁止自动重试。')));}
  catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; if (cause.importJobs === null) cause.importJobs = new ImportJobsProgress('preparation'); throw cause;}
}
async function importJobsOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ImportJobsRequestV1): Promise<ImportJobsResultV1> {
  owner.available(); const bibtex = request.kind === 'bibtex';
  const storage = await worker(async (): Promise<ImportStorage> => {
    const selected = await (bibtex ? package_.acceptBibtex(owner.catalog, key) : package_.acceptImportJobs(owner.catalog, key));
    let resources: ImportJobsResources, save: ImportStorage['save'];
    try {resources = await ImportJobsResources.load(owner.catalog, selected); save = bibtex ? [await SaveResources.load(owner.catalog, selected), await CatalogResources.load(owner.catalog, selected)] : null;}
    catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause);}
    let guard; try {guard = await database.lock();} catch (cause) {throw ownerError(cause);} await guard.close();
    return {database, resources, save};
  }, () => traceError('plugin_host_accept_failed', '导入资源核对任务未完成。'));
  if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  // BibTeX probes the same host guard immediately; other requests await that owner.
  const slot = bibtex ? owner.hostMutex.tryAcquire() : await owner.hostMutex.acquire();
  if (slot === null) throw traceError('plugin_host_busy', '文献原生实例已有在途请求。');
  let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {const host = await owner.ensureHost(key); before = host.requestIdentity(); result = {Ok: await runImportJobs(owner, host, storage, request)} as const;}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
export function ownerError(cause: unknown): NativeHostError {
  if (!(cause instanceof DataError)) throw cause;
  const category = {Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Sql: 'DATA_RUNTIME_STORAGE', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'}[cause.kind];
  const error = traceError('storage_error', `Core数据拥有者不可用：${category}`); if (cause.kind === 'Sql') error.saveDatabaseError = SafeDatabaseError.sql('owner', cause.cause); return error;
}
