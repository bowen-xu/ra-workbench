// Original context_metadata/calls.rs. Exact-input projection through the existing request-file and host owner.
import {isDeepStrictEqual} from 'node:util';
import {ContextMetadataInputV1Serde, type ContextMetadataRequestV1} from '@research-assistant/workbench-backend-sdk/context-metadata';
import {encodePayload, PaperContextCodecError} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {ContextMetadataCapture} from '../../../context-metadata.mts';
import type {NativeHostError} from '../../../native/index.mts';
import type {NativeHost} from '../../../native/transport.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {LiteratureTraceService} from '../../service.mts';
export async function projectContextMetadata(owner: LiteratureTraceService, host: NativeHost, capture: ContextMetadataCapture): Promise<string> {
  let encoded;
  try {encoded = await new OwnedTask(async () => {try {return {Ok: encodePayload(capture.input, ContextMetadataInputV1Serde)};} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: cause}; throw cause;}}).take();}
  catch {throw LiteratureTraceService.error('plugin_host_context_metadata_encode_failed', '文献元数据输入编码未完成。');}
  if ('Err' in encoded) throw LiteratureTraceService.error('plugin_host_context_metadata_encode_failed', '文献元数据输入不符合纯调用契约。');
  let input: ContextMetadataRequestV1, expected: ContextMetadataRequestV1;
  try {[input, expected] = await new OwnedTask(async () => {const request = {cborBase64: encoded.Ok!}; return [structuredClone(request), request] as const;}).take();}
  catch {throw LiteratureTraceService.error('plugin_host_context_metadata_encode_failed', '文献元数据输入未完成。');}
  owner.available(); const before = host.requestIdentity(); let output;
  try {output = await host.catalogCall({kind: 'projectContextMetadata', input}, 60_000, owner.stopped.signal);} catch (cause) {
    const error = owner.stopped.signal.aborted ? LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭文献来源读取。') : cause as NativeHostError;
    const identity = host.requestIdentity(); if (identity !== null && !isDeepStrictEqual(identity, before)) {error.instanceId = identity[0]; error.requestId = identity[1];} else error.requestId = null;
    throw error;
  }
  if (output.kind !== 'contextMetadata') throw metadataMismatch(host);
  let matched: boolean; try {matched = await new OwnedTask(async () => isDeepStrictEqual(output.outcome.input, expected)).take();} catch {throw host.error('plugin_host_context_metadata_match_failed', '文献元数据结果核对未完成。');}
  if (!matched) throw metadataMismatch(host);
  const decision = output.outcome.decision; if (decision.status === 'projected') return decision.bodyJson;
  throw host.error('plugin_host_context_metadata_rejected', '文献元数据基础值不符合原正文投影契约。');
}
function metadataMismatch(host: NativeHost): NativeHostError {return host.error('plugin_host_response_mismatch', '文献元数据纯结果与本次输入或阶段不匹配。');}
