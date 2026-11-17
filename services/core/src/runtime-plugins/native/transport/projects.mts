// Original core/runtime_plugins/native/transport/projects.rs, Workbench c54f796.
import type {Input, Output} from '@research-assistant/workbench-backend-sdk/writing-project';
import {OutputSerde} from '@research-assistant/workbench-backend-sdk/writing-project';
import {failureKindCode} from '@research-assistant/workbench-backend-sdk/writing-projects-protocol';
import type {ImportPreview} from '@research-assistant/workbench-backend-sdk/protocol';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {OwnedTask} from '../owned-task.mts';
import type {WireResponse} from '../wire.mts';
import {readPayload} from './catalog.mts';
import type {NativeHost} from '../transport.mts';
function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true; if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => equal(value, right[index]));
  const keys = Object.keys(left); return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(Reflect.get(left, key), Reflect.get(right, key)));
}
export async function projectCall(host: NativeHost, input: Input, waitMs: number, signal?: AbortSignal): Promise<Output> {
  if (host.profile !== NativeProfile.WritingProjects) throw host.error('plugin_host_profile_unsupported', '当前原生实例不接受写作工程协议。');
  const response = await host.exchange(host.projectRequest({kind: 'initialize'}), {kind: 'projects', input}, waitMs, signal);
  if (response.kind !== 'projects') throw host.error('plugin_host_protocol_invalid', '原生插件未返回写作工程结果。'); return response.output;
}
export async function projectPreviewCall(host: NativeHost, sourcePath: string, waitMs: number, signal?: AbortSignal): Promise<ImportPreview> {
  if (host.profile !== NativeProfile.WritingProjects) throw host.error('plugin_host_profile_unsupported', '当前原生实例不接受写作工程协议。');
  const response = await host.exchange(host.projectRequest({kind: 'previewImport', sourcePath}), null, waitMs, signal);
  if (response.kind === 'projectBody' && response.body.kind === 'previewImportResult') {if (response.body.outcome.status === 'success') return response.body.outcome.preview; throw host.domainError(response.body.outcome.error);}
  throw host.error('plugin_host_protocol_invalid', '原生插件未返回导入预览结果。');
}
export async function readProjectResponse(host: NativeHost, response: WireResponse, expected: Input, signal?: AbortSignal): Promise<WireResponse> {
  if (response.kind !== 'projectBody') throw host.error('plugin_host_protocol_invalid', '原生写作结果种类不匹配。');
  if (response.body.kind === 'projectFailure') {host.payloadInflight = false; throw host.error(failureKindCode(response.body.failure), response.body.message);}
  if (response.body.kind !== 'projectResult') throw host.error('plugin_host_protocol_invalid', '原生写作结果种类不匹配。');
  const directory = host.staged?.inputDirectory?.path(); if (directory === undefined) throw host.error('plugin_host_payload_invalid', '写作结果拥有者不可用。');
  const payload = response.body.payload;
  host.outputReading = new OwnedTask(async () => ({kind: 'projects', output: await readPayload(directory, payload, NativeProfile.WritingProjects, '写作工程结果', OutputSerde)}) as WireResponse);
  const task = host.outputReading; let output: WireResponse;
  try {output = await task.take(signal);} catch (cause) {if (signal?.aborted || cause instanceof NativeHostError) throw cause; throw host.error('plugin_host_payload_invalid', '写作结果读取任务未完成。');}
  host.outputReading = null;
  if (output.kind !== 'projects') throw host.error('plugin_host_response_mismatch', '写作读取任务返回其他协议结果。');
  if (!equal(output.output.input, expected)) throw host.error('plugin_host_response_mismatch', '写作结果与本次完整输入不匹配。');
  host.payloadInflight = false; return output;
}
