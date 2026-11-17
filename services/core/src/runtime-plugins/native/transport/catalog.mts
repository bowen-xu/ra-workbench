// Original core/runtime_plugins/native/transport/catalog.rs, Workbench c54f796.
import path from 'node:path';
import {constants, readSync} from 'node:fs';
import {open} from 'node:fs/promises';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {readJson, PayloadError} from '@research-assistant/workbench-backend-sdk/streaming-payload';
import type {SnapshotRef} from '@research-assistant/workbench-backend-sdk/native-snapshot';
import type {CatalogInput, CatalogOutput, CatalogOperation} from '@research-assistant/workbench-backend-sdk/catalog';
import {CatalogOutputSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {catalogInputOperation} from '@research-assistant/workbench-backend-sdk/catalog/input';
import {catalogOutputOperation} from '@research-assistant/workbench-backend-sdk/catalog/output';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import type {WireResponse} from '../wire.mts';
import {OwnedTask, deadline, NativeWaitTimeout} from '../owned-task.mts';
import type {NativeHost} from '../transport.mts';
function ioKind(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return code === 'ENOENT' ? 'NotFound' : code === 'EACCES' || code === 'EPERM' ? 'PermissionDenied' : code === 'EISDIR' ? 'IsADirectory' : code === 'ELOOP' ? 'FilesystemLoop' : 'Other';
}
/** Hash exactly the parsed bytes; the original payload size controls this read. */
export async function readPayload<T>(directory: string, reference: SnapshotRef, profile: NativeProfile, label: string, codec: Serde<T>): Promise<T> {
  const invalid = () => NativeHostError.forProfile(profile, 'plugin_host_payload_invalid', `${label}的内容、长度或摘要无效。`).package(reference.packageKey);
  const ioFailure = (cause: unknown) => {const error = invalid(); error.message = `${label}读取失败：${ioKind(cause)}`; return error;};
  let file; try {file = await open(path.join(directory, reference.relativeHandle), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);} catch (cause) {throw ioFailure(cause);}
  try {
    let metadata; try {metadata = await file.stat({bigint: true});} catch (cause) {throw ioFailure(cause);}
    if (!metadata.isFile() || metadata.size !== reference.byteSize) throw invalid();
    try {return readJson({read(buffer) {try {return readSync(file.fd, buffer);} catch (cause) {throw Object.assign(new Error('native payload read'), {kind: ioKind(cause)});}}}, reference.byteSize, reference.sha256, codec);}
    catch (cause) {
      const error = invalid(); if (cause instanceof PayloadError) {
        const failure = cause.failure;
        if (failure.kind === 'Io' || failure.kind === 'Invalid' && failure.ioKind !== null) error.message = `${label}读取失败：${failure.ioKind}`;
        else if (failure.kind === 'Invalid') error.message = `${label}解析失败：${failure.category}（行${failure.line}，列${failure.column}）。`;
      }
      throw error;
    }
  } finally {await file.close();}
}
export async function catalogCall(host: NativeHost, input: CatalogInput, waitMs: number, signal?: AbortSignal): Promise<CatalogOutput> {
  if (host.profile !== NativeProfile.NoteTraceDecision) throw host.error('plugin_host_profile_unsupported', '当前原生实例不接受文献目录协议。');
  const response = await host.exchange(host.literatureRequest({kind: 'initialize'}), {kind: 'catalog', input}, waitMs, signal);
  if (response.kind !== 'catalog') throw host.error('plugin_host_protocol_invalid', '原生插件未返回目录结果。'); return response.output;
}
export async function readCatalogResponse(host: NativeHost, response: WireResponse, operation: CatalogOperation, signal?: AbortSignal): Promise<WireResponse> {
  if (response.kind !== 'literature' || response.body.kind !== 'catalogResult') throw host.error('plugin_host_protocol_invalid', '原生目录结果种类不匹配。');
  const directory = host.staged?.inputDirectory?.path(); if (directory === undefined) throw host.error('plugin_host_payload_invalid', '目录结果拥有者不可用。');
  const payload = response.body.payload;
  host.outputReading = new OwnedTask(async () => ({kind: 'catalog', output: await readPayload(directory, payload, NativeProfile.NoteTraceDecision, '目录结果', CatalogOutputSerde)}) as WireResponse);
  const task = host.outputReading; let output: WireResponse;
  try {output = await task.take(signal);} catch (cause) {if (signal?.aborted || cause instanceof NativeHostError) throw cause; throw host.error('plugin_host_payload_invalid', '目录结果读取任务未完成。');}
  host.outputReading = null;
  if (output.kind !== 'catalog') throw host.error('plugin_host_response_mismatch', '目录读取任务返回其他协议结果。');
  if (catalogOutputOperation(output.output) !== operation) throw host.error('plugin_host_response_mismatch', '目录结果与本次阶段不匹配。');
  host.payloadInflight = false; return output;
}
export async function finishPayloadRead(host: NativeHost): Promise<void> {
  const task = host.outputReading; if (task === null) return;
  try {await deadline(2000, signal => task.take(signal)); host.outputReading = null;}
  catch (cause) {host.outputReading = null; if (cause instanceof NativeWaitTimeout) {task.abort(); host.inputCleanup.record('TimedOut');} else host.inputCleanup.record('Other');}
}
