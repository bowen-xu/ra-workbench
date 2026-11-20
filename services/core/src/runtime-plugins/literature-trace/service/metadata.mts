import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/metadata.rs. The existing host/task owner spans both original SQL commits.
import type {MetadataRequestV1, MetadataResultV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {RuntimePluginError} from '../../index.mts';
import {CatalogResources} from '../../literature-catalog/data.mts';
import {SaveResources} from '../../literature-catalog/save.mts';
import {MetadataFailure, MetadataResources} from '../../literature-metadata/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
import * as errors from './metadata/errors.mts';
import {runMetadata} from './metadata/run.mts';
export interface MetadataStorage {readonly database: SharedDatabase; readonly metadata: MetadataResources; readonly catalog: CatalogResources; readonly save: SaveResources}
export async function metadataBlock<T>(work: () => Promise<T>, failed: () => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await work()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw failed();} if ('Err' in result) throw result.Err; return result.Ok;}
export async function applyMetadata(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: MetadataRequestV1): Promise<MetadataResultV1> {
  try {return await metadataBlock(() => metadataOwned(owner, database, key, request), () => errors.unknown('owner', 'METADATA_OWNER_UNSETTLED'));}
  catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; cause.literatureMetadata ??= new MetadataFailure('preparation', {kind: 'owner', diagnostic: 'METADATA_NOT_DISPATCHED'}, {state: 'notStarted'}); throw cause;}
}
async function metadataStorage(owner: LiteratureTraceService, database: SharedDatabase, key: string): Promise<MetadataStorage> {
  owner.available(); return metadataBlock(async () => {
    const selected = await package_.acceptMetadata(owner.catalog, key);
    try {return {database, metadata: await MetadataResources.load(owner.catalog, selected), catalog: await CatalogResources.load(owner.catalog, selected), save: await SaveResources.load(owner.catalog, selected)};} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause);}
  }, () => LiteratureTraceService.error('plugin_host_accept_failed', '元数据固定资源核对任务未完成。'));
}
async function metadataOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: MetadataRequestV1): Promise<MetadataResultV1> {
  const storage = await metadataStorage(owner, database, key); if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  const slot = owner.hostMutex.tryAcquire(); if (slot === null) throw LiteratureTraceService.error('plugin_host_busy', '文献原生实例已有在途请求。'); let before: readonly [string, string] | null = null;
  try {
    owner.available(); let result;
    try {const host = await owner.ensureHost(key); before = host.requestIdentity(); result = {Ok: await runMetadata(owner, host, storage, request)} as const;}
    catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;}
  } finally {slot.release();}
}
