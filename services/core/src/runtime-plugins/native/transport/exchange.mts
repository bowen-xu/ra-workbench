// Original core/runtime_plugins/native/transport/exchange.rs, Workbench c54f796.
import {OutputStream} from '../../../agent/process.mts';
import {catalogInputOperation} from '@research-assistant/workbench-backend-sdk/catalog/input';
import {NativeHostError} from '../diagnostics.mts';
import {deadline, NativeWaitTimeout} from '../owned-task.mts';
import {WireFailure, type WireRequest, type WireResponse} from '../wire.mts';
import type {NativeHost, NativeInput} from '../transport.mts';
export async function exchange(host: NativeHost, request: WireRequest, snapshot: NativeInput | null, waitMs: number, outer?: AbortSignal): Promise<WireResponse> {
  if (host.isFailed()) {const error = host.error('plugin_host_connection_failed', '原生插件连接已失效，旧请求不会重放。'), cleanup = host.inputCleanup.failure(); if (cleanup !== null) error.addCleanup(cleanup); throw error;}
  host.lastRequestId = request.value.request.requestId;
  const catalogOperation = snapshot?.kind === 'catalog' ? catalogInputOperation(snapshot.input) : null, projectInput = snapshot?.kind === 'projects' ? structuredClone(snapshot.input) : null;
  let completed = false;
  try {
    let result: {ok: true; value: WireResponse} | {ok: false; error: NativeHostError};
    try {result = {ok: true, value: await deadline(waitMs, async signal => {
      if (snapshot !== null) await host.stageInput(request, snapshot, signal);
      const response = await requestInner(host, request, signal);
      return catalogOperation !== null ? host.readCatalogResponse(response, catalogOperation, signal) : projectInput !== null ? host.readProjectResponse(response, projectInput, signal) : response;
    }, outer)};}
    catch (cause) {
      if (outer?.aborted) throw cause;
      if (cause instanceof NativeWaitTimeout) result = {ok: false, error: host.error('plugin_host_timeout', '原生插件未在期限内回复；此请求不会自动重放。')};
      else if (cause instanceof NativeHostError) result = {ok: false, error: cause}; else throw cause;
    }
    const cleanup = await host.clearInput();
    if (cleanup !== null) {
      if (!result.ok) result.error.addCleanup(cleanup);
      else {const error = host.error('plugin_host_input_cleanup_failed', '原生输入未确认清理；本次不能报告完成。'); error.addCleanup(cleanup); result = {ok: false, error};}
    }
    if (!result.ok) {const identity = host.error(result.error.code, result.error.message); result.error.instanceId = identity.instanceId; result.error.requestId = identity.requestId; host.poison();}
    completed = true; if (!result.ok) throw result.error; return result.value;
  } finally {if (!completed) {await host.clearInput(); host.poison();}}
}
async function requestInner(host: NativeHost, request: WireRequest, signal: AbortSignal): Promise<WireResponse> {
  let bytes: Uint8Array; try {bytes = request.encode();} catch (cause) {if (cause instanceof WireFailure) throw host.error(cause.code, cause.message); throw cause;}
  let written = 0;
  while (written < bytes.length) {
    let count: number; try {count = await host.input.write(bytes.subarray(written), signal);} catch (cause) {if (signal.aborted) throw signal.reason; throw host.error('plugin_host_input_failed', String(cause));}
    if (count === 0) throw host.error('plugin_host_input_closed', '原生插件在接收请求前关闭输入。'); written += count;
  }
  while (true) {
    let chunk; try {chunk = await host.process.nextOutput(signal);} catch (cause) {if (signal.aborted) throw signal.reason; throw host.error('plugin_host_output_failed', String(cause));}
    if (chunk === null) throw host.error('plugin_host_exited', '原生插件在回复前退出。');
    if (chunk.stream === OutputStream.Stderr) {host.stderrBytes += chunk.bytes.length; if (host.stderrBytes > 16 * 1024) throw host.error('plugin_host_output_limit', '原生插件超出诊断输出预算；原始输出未保存。'); continue;}
    let frames: readonly Uint8Array[]; try {frames = host.decoder.push(chunk.bytes);} catch {throw host.error('plugin_host_output_limit', '原生插件输出为空帧或超出64MiB帧预算。');}
    if (frames.length === 0) continue;
    const frame = frames[0]; if (frames.length !== 1 || frame === undefined || !host.decoder.isEmpty()) throw host.error('plugin_host_protocol_invalid', '原生插件发送了未关联的额外回复。');
    try {return request.decodeResponse(frame);} catch (cause) {if (cause instanceof WireFailure) throw host.error(cause.code, cause.message); throw cause;}
  }
}
