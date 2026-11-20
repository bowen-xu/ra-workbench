// Original literature_trace/service/trash_cleanup.rs. One Native plan precedes the original whole-purge DB guard.
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {DataError} from '../../../data-interface/error.mts';
import {purge, checkPreparation, TrashCleanupFailure, TrashCleanupResources, type TrashCleanupProblem} from '../../literature-trash-cleanup/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
export async function purgeExpiredTrash(owner: LiteratureTraceService, database: SharedDatabase, key: string): Promise<string[]> {
  const task = new OwnedTask(async () => {try {return {Ok: await purgeOwned(owner, database, key)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}});
  let result; try {result = await task.take();} catch {throw new TrashCleanupFailure('owner', {kind: 'owner', diagnostic: 'TRASH_CLEANUP_WORKER_UNSETTLED'}, {state: 'unknown'}).native().package(key);} if ('Err' in result) throw result.Err.package(key); return result.Ok;
}
async function trashCleanupResources(owner: LiteratureTraceService, key: string): Promise<TrashCleanupResources> {
  owner.available(); const task = new OwnedTask(async () => {try {const selected = await package_.acceptTrashCleanup(owner.catalog, key); return {Ok: await TrashCleanupResources.load(owner.catalog, selected)} as const;} catch (cause) {if (!(cause instanceof Error) || !('code' in cause)) throw cause; return {Err: cause instanceof NativeHostError ? cause : LiteratureTraceService.error(String(cause.code), cause.message)} as const;}});
  let result; try {result = await task.take();} catch {throw LiteratureTraceService.error('plugin_host_accept_failed', '文献到期清理资源核对任务未完成。');} if ('Err' in result) throw result.Err; return result.Ok;
}
async function purgeOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string): Promise<string[]> {
  const resources = await trashCleanupResources(owner, key); if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  const slot = await owner.hostMutex.acquire(); let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {if (resources.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_response_mismatch', '清理资源不属于本次插件包。'); const host = await owner.ensureHost(key); before = host.requestIdentity(); result = {Ok: await runTrashCleanup(owner, host, database, resources)} as const;}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
async function runTrashCleanup(owner: LiteratureTraceService, host: NativeHost, database: SharedDatabase, resources: TrashCleanupResources): Promise<string[]> {
  owner.available(); let output; try {output = await host.catalogCall({kind: 'prepareTrashCleanup'}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭文献到期清理准备。'); throw cause;}
  if (output.kind !== 'trashCleanupPreparation') throw host.error('plugin_host_response_mismatch', '文献到期清理准备结果种类不匹配。');
  let plan; try {plan = checkPreparation(output.outcome);} catch (cause) {if (!(cause instanceof TrashCleanupFailure)) throw cause; throw bind(host, cause.native());}
  try {owner.available();} catch (cause) {throw bind(host, cause);}
  const task = new OwnedTask(async () => {
    let guard; try {guard = await database.lock();} catch (cause) {if (!(cause instanceof DataError)) throw cause; return {Err: ownerError(cause)} as const;}
    try {try {return {Ok: await purge(guard, resources, plan)} as const;} catch (cause) {if (!(cause instanceof TrashCleanupFailure)) throw cause; return {Err: cause.native()} as const;}} finally {await guard.close();}
  });
  let result; try {result = await task.take();} catch {throw bind(host, new TrashCleanupFailure('owner', {kind: 'owner', diagnostic: 'TRASH_CLEANUP_WRITER_UNSETTLED'}, {state: 'unknown'}).native());} if ('Err' in result) throw bind(host, result.Err); return result.Ok;
}
function ownerError(cause: DataError): NativeHostError {
  const problem: TrashCleanupProblem = cause.kind === 'Sql' ? {kind: 'database', diagnostic: SafeDatabaseError.sql('owner', cause.cause)} : {kind: 'owner', diagnostic: ({Unavailable: 'DATA_RUNTIME_UNAVAILABLE', Pair: 'DATA_RUNTIME_PAIR_INVALID', Log: 'DATA_RUNTIME_LOG', Admission: 'DATA_RUNTIME_ADMISSION'} as const)[cause.kind]};
  return new TrashCleanupFailure('owner', problem, {state: 'notStarted'}).native();
}
function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
