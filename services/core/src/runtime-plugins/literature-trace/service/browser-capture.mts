import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/browser_capture.rs. Accepted capture owns its lifetime through final settlement.
import {traceError} from '../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import type {BrowserCaptureInputV1, BrowserCapturePreparationV1} from '@research-assistant/workbench-backend-sdk/browser-capture';
import type {DecisionOrigin} from '../../../ai/structured-resource-validation.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import {RuntimePluginError} from '../../index.mts';
import {AttachmentResources} from '../../literature-attachments/resources.mts';
import {CaptureFailure, CaptureResources, CaptureStorage, execute} from '../../literature-browser-capture/index.mts';
import {SaveResources} from '../../literature-catalog/save.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
export async function browserCaptureDeclared(owner: LiteratureTraceService, key: string): Promise<void> {await package_.acceptBrowserCapture(owner.catalog, key);}
export function browserCapture(owner: LiteratureTraceService, store: AppStore, key: string, scope: string, input: BrowserCaptureInputV1, bytes: Uint8Array): Promise<JsonValue> {
  const task = new OwnedTask(async () => {
    owner.available(); const lifetime = await owner.doiOperations.read();
    try {
      owner.available(); const resources = await browserCaptureStorage(owner, key), [prepared, origin] = await prepareBrowserCapture(owner, key, input); owner.available();
      const execution = new OwnedTask(async () => {try {return {Ok: await execute(store, resources, scope, prepared, bytes)} as const;} catch (cause) {if (!(cause instanceof CaptureFailure)) throw cause; return {Err: cause} as const;}});
      let result; try {result = await execution.take();} catch {throw captureFailure(new CaptureFailure('Technical', 'browser_capture_owner_unsettled'), key, origin);}
      if ('Err' in result) throw captureFailure(result.Err, key, origin); return result.Ok;
    } finally {lifetime.release();}
  });
  return task.take().catch(cause => {if (cause instanceof NativeHostError) throw cause; throw captureFailure(new CaptureFailure('Technical', 'browser_capture_owner_unsettled'), key, null);});
}
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
async function browserCaptureStorage(owner: LiteratureTraceService, key: string): Promise<CaptureStorage> {
  const task = new OwnedTask(async () => {
    const selected = await package_.acceptBrowserCapture(owner.catalog, key);
    try {return new CaptureStorage(await CaptureResources.load(owner.catalog, selected), await SaveResources.load(owner.catalog, selected), await AttachmentResources.loadAttach(owner.catalog, selected));}
    catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause).package(key);}
  });
  try {return await task.take();} catch (cause) {if (cause instanceof NativeHostError) throw cause; throw traceError('worker_unavailable', '浏览器采集资源读取线程不可用。');}
}
async function prepareBrowserCapture(owner: LiteratureTraceService, key: string, input: BrowserCaptureInputV1): Promise<readonly [BrowserCapturePreparationV1, DecisionOrigin]> {
  if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  owner.available(); const slot = await owner.hostMutex.acquire();
  try {
    owner.available(); let result;
    try {
      const host = await owner.ensureHost(key), before = host.requestIdentity(); owner.available(); let output;
      try {output = await host.catalogCall({kind: 'prepareBrowserCapture', input}, 60_000, owner.stopped.signal);} catch (cause) {
        const error = owner.stopped.signal.aborted ? traceError('plugin_host_stopping', '应用正在关闭浏览器采集。') : cause; if (!(error instanceof NativeHostError)) throw error;
        const current = host.requestIdentity(); if (current !== null && !isDeepStrictEqual(current, before)) {error.instanceId = current[0]; error.requestId = current[1];} else error.requestId = null; throw error;
      }
      if (output.kind !== 'browserCapture') throw host.error('plugin_host_response_mismatch', '浏览器采集结果种类不匹配。');
      if (!isDeepStrictEqual(output.input, input)) throw host.error('plugin_host_response_mismatch', '浏览器采集结果与本次输入不匹配。');
      const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '浏览器采集结果缺少本次身份。');
      result = {Ok: [output.preparation, {packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]}] as const} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    return await owner.finishDomain(result);
  } finally {slot.release();}
}
function captureFailure(error: CaptureFailure, key: string, origin: DecisionOrigin | null): NativeHostError {const failure = error.intoNative().package(key); if (origin !== null) {failure.instanceId = origin.instanceId; failure.requestId = origin.nativeRequestId;} return failure;}
