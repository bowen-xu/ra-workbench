import {traceRuntimeError} from '../service-error.mts';
// Original service/reading_units.rs. Keep host ownership until accepted fixed SQL settles.
import {traceError} from '../service-error.mts';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {apply, checkPreparation, ReadingUnitFailure as F, ReadingUnitResources, type ReadingUnitRequest, type ReadingUnitResult} from '../../literature-reading-units/index.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
async function worker<T>(run: () => Promise<T>): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw F.unknown().native();} if ('Err' in result) throw result.Err; return result.Ok;}
export async function readingUnits(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ReadingUnitRequest): Promise<ReadingUnitResult> {const id = request.kind === 'save' ? request.draft.id : null; try {return await worker(() => readingUnitsOwned(owner, database, key, request));} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; if (cause.readingUnits !== null && cause.readingUnits.readingUnitId === null) cause.readingUnits.readingUnitId = id; throw cause;}}
async function readingUnitsOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: ReadingUnitRequest): Promise<ReadingUnitResult> {
  owner.available(); const resources = await worker(async () => {const selected = await package_.acceptReadingUnits(owner.catalog, key); let resources; try {resources = await ReadingUnitResources.load(owner.catalog, selected);} catch (cause) {throw traceRuntimeError(cause);} let guard; try {guard = await database.lock();} catch (cause) {throw F.owner(cause).native();} await guard.close(); return resources;});
  if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'); const slot = await owner.hostMutex.acquire(); try {owner.available(); let before: readonly [string, string] | null = null, result;
    try {if (resources.packageKey() !== key) throw new F('preparation', {kind: 'binding'}).native(); const host = await owner.ensureHost(key); before = host.requestIdentity(); try {result = {Ok: await runReadingUnits(owner, host, database, resources, request)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw bind(host, cause);}} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; if (before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
async function runReadingUnits(owner: LiteratureTraceService, host: NativeHost, database: SharedDatabase, resources: ReadingUnitResources, request: ReadingUnitRequest): Promise<ReadingUnitResult> {
  owner.available(); let output; try {output = await host.catalogCall({kind: 'prepareReadingUnit', input: structuredClone(request)}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭阅读单元准备。'); throw cause;} if (output.kind !== 'readingUnitPreparation') throw new F('preparation', {kind: 'binding'}).native(); try {checkPreparation(request, output.outcome);} catch (cause) {if (!(cause instanceof F)) throw cause; throw cause.native();} owner.available();
  return worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw F.owner(cause).native();} try {try {return await apply(guard, resources, output.outcome);} catch (cause) {if (!(cause instanceof F)) throw cause; throw cause.native();}} finally {await guard.close();}});
}
function bind(host: NativeHost, error: NativeHostError): NativeHostError {const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
