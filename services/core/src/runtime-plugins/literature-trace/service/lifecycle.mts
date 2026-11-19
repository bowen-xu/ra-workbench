// Original literature_trace/service/lifecycle.rs. Accepted SQL is retained through original settlement.
import type {LifecycleRequestV1} from '@research-assistant/workbench-backend-sdk/literature-lifecycle';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {DataError} from '../../../data-interface/error.mts';
import {apply, checkPreparation, LifecycleFailure, LifecycleResources, type LifecycleProblem} from '../../literature-lifecycle/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
export async function applyLiteratureLifecycle(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: LifecycleRequestV1): Promise<void> {
  const batch = request.kind === 'trashMany', task = new OwnedTask(async () => {try {await lifecycleOwned(owner, database, key, request); return {Ok: undefined} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}});
  let error: NativeHostError;
  try {const result = await task.take(); if ('Ok' in result) return; error = result.Err;} catch {error = new LifecycleFailure('owner', {kind: 'owner', diagnostic: 'LIFECYCLE_WORKER_UNSETTLED'}, {state: 'unknown'}).native(batch);}
  error.packageKey = key; error.literatureLifecycle ??= new LifecycleFailure('preparation', {kind: 'owner', diagnostic: 'LIFECYCLE_NOT_DISPATCHED'}, {state: 'notDispatched'}); throw error;
}
async function lifecycleResources(owner: LiteratureTraceService, key: string): Promise<LifecycleResources> {
  owner.available(); const task = new OwnedTask(async () => {try {const selected = await package_.acceptLiteratureLifecycle(owner.catalog, key); return {Ok: await LifecycleResources.load(owner.catalog, selected)} as const;} catch (cause) {if (!(cause instanceof Error) || !('code' in cause)) throw cause; return {Err: cause instanceof NativeHostError ? cause : LiteratureTraceService.error(String(cause.code), cause.message)} as const;}});
  let result; try {result = await task.take();} catch {throw LiteratureTraceService.error('plugin_host_accept_failed', '文献生命周期资源核对任务未完成。');} if ('Err' in result) throw result.Err; return result.Ok;
}
async function lifecycleOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: LifecycleRequestV1): Promise<void> {
  const resources = await lifecycleResources(owner, key); if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  const slot = owner.hostMutex.tryAcquire(); if (slot === null) throw LiteratureTraceService.error('plugin_host_busy', '文献原生实例已有在途请求。');
  let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {
      if (resources.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_response_mismatch', '文献生命周期资源不属于本次插件包。'); const host = await owner.ensureHost(key); before = host.requestIdentity();
      await runLifecycle(owner, host, database, resources, request); result = {Ok: undefined} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
async function runLifecycle(owner: LiteratureTraceService, host: NativeHost, database: SharedDatabase, resources: LifecycleResources, request: LifecycleRequestV1): Promise<void> {
  const batch = request.kind === 'trashMany'; owner.available(); let output;
  try {output = await host.catalogCall({kind: 'prepareLiteratureLifecycle', request}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭文献生命周期准备。'); throw cause;}
  let ids: readonly string[];
  if (output.kind === 'literatureLifecyclePreparation' && output.outcome.status === 'ready') {try {checkPreparation(request, output.outcome.request, output.outcome.trashItemIds);} catch (cause) {if (!(cause instanceof LifecycleFailure)) throw cause; throw bind(host, cause.native(batch));} ids = output.outcome.trashItemIds;}
  else if (output.kind === 'literatureLifecyclePreparation' && output.outcome.status === 'rejected') {
    const check = new OwnedTask(async () => {try {const guard = await database.lock(); await guard.close(); return {Ok: undefined} as const;} catch (cause) {if (!(cause instanceof DataError)) throw cause; return {Err: ownerError(cause, batch)} as const;}});
    let result; try {result = await check.take();} catch {throw bind(host, new LifecycleFailure('owner', {kind: 'owner', diagnostic: 'LIFECYCLE_OWNER_CHECK_FAILED'}, {state: 'notDispatched'}).native(batch));} if ('Err' in result) throw bind(host, result.Err); throw host.error(output.outcome.error.code, output.outcome.error.message);
  } else throw host.error('plugin_host_response_mismatch', '文献生命周期准备结果种类不匹配。');
  try {owner.available();} catch (cause) {throw bind(host, cause);}
  const task = new OwnedTask(async () => {
    let guard; try {guard = await database.lock();} catch (cause) {if (!(cause instanceof DataError)) throw cause; return {Err: ownerError(cause, batch)} as const;}
    try {try {await apply(guard, resources, request, ids); return {Ok: undefined} as const;} catch (cause) {if (!(cause instanceof LifecycleFailure)) throw cause; return {Err: cause.native(batch)} as const;}} finally {await guard.close();}
  });
  let result; try {result = await task.take();} catch {throw bind(host, new LifecycleFailure('execution', {kind: 'owner', diagnostic: 'LIFECYCLE_WRITER_UNSETTLED'}, {state: 'unknown'}).native(batch));} if ('Err' in result) throw bind(host, result.Err);
}
function ownerError(cause: DataError, batch: boolean): NativeHostError {
  const problem: LifecycleProblem = cause.kind === 'Sql' ? {kind: 'database', diagnostic: SafeDatabaseError.sql('owner', cause.cause)} : {kind: 'owner', diagnostic: ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind]};
  return new LifecycleFailure('owner', problem, {state: 'notDispatched'}).native(batch);
}
function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
