import {traceRuntimeError} from '../service-error.mts';
// Original service/reference_records.rs. The same host mutex spans preparation, accepted SQL and postcommit codecs.
import {traceError} from '../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import type {ReferenceRecordPlanV1} from '@research-assistant/workbench-backend-sdk/reference-records';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {RuntimePluginError} from '../../index.mts';
import {ReferenceFailure, ReferenceProgress, ReferenceResources, list, save, type ReferenceRequest, type ReferenceResult} from '../../literature-reference-records/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import {OwnedTask, type OwnedTaskFailureKind} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
interface Storage {readonly database: SharedDatabase; readonly resources: ReferenceResources}
export async function referenceWorker<T>(work: () => Promise<T>, unknown: (cause: unknown, failure: OwnedTaskFailureKind) => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await work()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch (cause) {const failure = task.failureKind(); if (failure === null) throw cause; throw unknown(cause, failure);} if ('Err' in result) throw result.Err; return result.Ok;}
/** Expected Native failures have already become Err; only an escaping action
 * rejection maps to the original read-worker panic category. */
export function referenceReadFailure(_cause: unknown, failure: OwnedTaskFailureKind): NativeHostError {
  const category = failure === 'rejected' ? 'REFERENCE_READ_PANICKED' : 'REFERENCE_READ_CANCELLED', error = new ReferenceProgress('execution').failure({kind: 'owner', diagnostic: category}).native();
  error.code = 'db_query_worker_failed'; error.message = '参考文献查询工作线程失败：' + category; return error;
}
export async function referenceRecords(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ReferenceRequest): Promise<ReferenceResult> {
  try {return await referenceWorker(() => referenceRecordsOwned(owner, database, key, request), () => ReferenceFailure.unknown('execution', 'REFERENCE_TASK_UNSETTLED').native());}
  catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; cause.referenceRecords ??= new ReferenceProgress('preparation').failure({kind: 'owner', diagnostic: 'REFERENCE_NOT_DISPATCHED'}); throw cause;}
}
async function referenceRecordsOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ReferenceRequest): Promise<ReferenceResult> {
  owner.available(); const storage: Storage = await referenceWorker(async () => {
    const selected = await package_.acceptReferenceRecords(owner.catalog, key); let resources; try {resources = await ReferenceResources.load(owner.catalog, selected);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause);}
    if (resources.packageKey() !== key) throw new ReferenceProgress('resources').failure({kind: 'binding'}).native(); let guard; try {guard = await database.lock();} catch (cause) {throw ReferenceFailure.owner(cause).native();} await guard.close(); return {database, resources};
  }, () => traceError('plugin_host_accept_failed', '参考记录资源核对任务未完成。'));
  if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'); const slot = await owner.hostMutex.acquire(); let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {const host = await owner.ensureHost(key); before = host.requestIdentity(); try {result = {Ok: await runReferenceRecords(owner, host, storage, request)} as const;} catch (cause) {throw bind(host, cause);}}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
async function runReferenceRecords(owner: LiteratureTraceService, host: NativeHost, storage: Storage, request: ReferenceRequest): Promise<ReferenceResult> {
  if (request.kind === 'list') {
    owner.available(); return referenceWorker(async () => {let guard; try {guard = await storage.database.lock();} catch (cause) {throw ReferenceFailure.owner(cause).native();} try {try {return {kind: 'records', records: await list(guard.raw, storage.resources, request.paperId)};} catch (cause) {if (!(cause instanceof ReferenceFailure)) throw cause; throw cause.native();}} finally {await guard.close();}}, referenceReadFailure);
  }
  const draft = request.draft; owner.available(); let output;
  try {output = await host.catalogCall({kind: 'prepareReferenceRecord', input: {draft}}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭参考记录准备。'); throw cause;}
  if (output.kind !== 'referenceRecordPreparation') throw host.error('plugin_host_response_mismatch', '参考记录准备回复种类不匹配。'); const outcome = output.outcome; let plan: ReferenceRecordPlanV1;
  if (outcome.status === 'ready' && isDeepStrictEqual(outcome.plan.draft, draft)) plan = outcome.plan;
  else if (outcome.status === 'rejected' && ['invalidFields', 'invalidStates', 'invalidMetadataFields'].includes(outcome.reason)) {
    const error = await referenceWorker(async () => {let guard; try {guard = await storage.database.lock();} catch (cause) {throw ReferenceFailure.owner(cause).native();} try {return new ReferenceProgress('validation').failure({kind: 'domain', diagnostic: outcome.reason});} finally {await guard.close();}}, () => ReferenceFailure.unknown('validation', 'REFERENCE_VALIDATION_UNSETTLED').native()); throw error.native();
  } else throw host.error('plugin_host_response_mismatch', '参考记录准备与本次原输入不匹配。');
  owner.available(); return referenceWorker(async () => {let guard; try {guard = await storage.database.lock();} catch (cause) {throw ReferenceFailure.owner(cause).native();} try {try {return {kind: 'record', record: await save(guard, storage.resources, plan)};} catch (cause) {if (!(cause instanceof ReferenceFailure)) throw cause; throw cause.native();}} finally {await guard.close();}}, () => ReferenceFailure.unknown('execution', 'REFERENCE_WRITER_UNSETTLED').native());
}
function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
