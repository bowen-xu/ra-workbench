// Original service/context_metadata.rs. One owned ordinary-tool invocation; only pure metadata projection waits on Native.
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../storage/app-store.mts';
import * as metadataRuntime from '../../../agent/context-session/resource-tools/metadata-runtime.mts';
import {ContextMetadataResources} from '../../context-metadata.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import type {RuntimePluginError} from '../../index.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/index.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
import {SourceReadError} from './structured-source.mts';
import {projectContextMetadata} from './context-metadata/calls.mts';
export async function readContextMetadata(owner: LiteratureTraceService, store: AppStore, key: string, record: SubmissionRecord, call: ToolCall): Promise<JsonValue> {
  let result;
  try {result = await new OwnedTask(async () => {try {return {Ok: await readContextMetadataOwned(owner, store, key, record, call)};} catch (cause) {if (cause instanceof SourceReadError) return {Err: cause}; throw cause;}}).take();} catch {result = {Err: metadataRuntime.workerUnsettled()};}
  if ('Err' in result) {const failure = result.Err!; if (failure.value.kind === 'Native' && failure.value.error.value.kind === 'native') failure.value.error.value.error.packageKey = key; throw failure;}
  return result.Ok!;
}
async function readContextMetadataOwned(owner: LiteratureTraceService, store: AppStore, key: string, record: SubmissionRecord, call: ToolCall): Promise<JsonValue> {
  const lifetime = await owner.doiOperations.read();
  try {
    let resources: ContextMetadataResources | null = null, cache = new metadataRuntime.Cache();
    for (;;) {
      const [next, result] = await metadataRuntime.attempt(store.clone(), structuredClone(record), structuredClone(call), resources?.clone() ?? null, cache); cache = next;
      if (!result.ok) throw result.error;
      const step = result.step; if (step.kind === 'Complete') return step.value; if (step.kind === 'Writing') continue;
      if (step.kind === 'Resources') {
        available(owner); let loaded;
        try {loaded = await new OwnedTask(async () => {
          try {const accepted = await package_.acceptContextMetadata(owner.catalog, key); let resources; try {resources = await ContextMetadataResources.load(owner.catalog, accepted);} catch (cause) {throw metadataResourceError(cause as RuntimePluginError, key);} return {Ok: resources};}
          catch (cause) {if (cause instanceof NativeHostError) return {Err: cause}; throw cause;}
        }).take();} catch {throw metadataRuntime.workerUnsettled();}
        if ('Err' in loaded) throw metadataNativeError(loaded.Err!, 'admission');
        if (loaded.Ok!.packageKey() !== key) throw metadataNativeError(LiteratureTraceService.error('plugin_host_response_mismatch', '文献元数据资源不属于本次选定包。'), 'admission');
        resources = loaded.Ok!; continue;
      }
      if (process.platform === 'win32') throw metadataNativeError(LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'), 'admission');
      const slot = await owner.hostMutex.acquire();
      try {
        available(owner); let before: readonly [string, string] | null = null, projected;
        try {const host = await owner.ensureHost(key); before = host.requestIdentity(); projected = {Ok: await projectContextMetadata(owner, host, step.capture)};} catch (cause) {projected = {Err: cause as NativeHostError};}
        const noStageRequest = 'Err' in projected && projected.Err!.requestId === null; let body: string;
        try {body = await owner.finishDomain(projected);} catch (cause) {
          const error = cause as NativeHostError; if (noStageRequest || before !== null && error.instanceId === before[0] && error.requestId === before[1]) error.requestId = null;
          throw metadataNativeError(error, 'source-preparation');
        }
        cache.resolved(step.capture, body);
      } finally {slot.release();}
    }
  } finally {lifetime.release();}
}
function available(owner: LiteratureTraceService): void {try {owner.available();} catch (cause) {throw metadataNativeError(cause as NativeHostError, 'admission');}}
export function metadataNativeError(error: NativeHostError, phase: string): SourceReadError {return SourceReadError.native(error, phase, 'notStarted');}
/** Only the three fixed resources have known logical identities; other package errors retain their original diagnostics. */
export function metadataResourceError(error: RuntimePluginError, packageKey: string): NativeHostError {
  const resource = error.resourcePath === 'data/context-metadata-header.v1.sql' ? 'header' : error.resourcePath === 'data/context-metadata-creators.v1.sql' ? 'creators' : error.resourcePath === 'data/context-metadata-identifiers.v1.sql' ? 'identifiers' : null;
  const native = LiteratureTraceService.error(error.code, error.message).package(packageKey);
  if (resource !== null) {const failure = new PluginDataError('plugin_data_resource_unavailable', '文献元数据固定读取资源不可用。', packageKey, `literature.context-metadata.${resource}`, 1, 'resource'); failure.safeCause = error.code; native.dataError = failure;}
  return native;
}
