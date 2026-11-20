// Original core/runtime_plugins/native/transport/inputs.rs, Workbench c54f796.
import {catalogInputOperation} from '@research-assistant/workbench-backend-sdk/catalog';
import {inputOperation as projectInputOperation} from '@research-assistant/workbench-backend-sdk/writing-project';
import {InputLease} from '../../literature-trace/input.mts';
import {NativeHostError} from '../diagnostics.mts';
import {OwnedTask, deadline, NativeWaitTimeout} from '../owned-task.mts';
import type {WireRequest} from '../wire.mts';
import type {NativeHost, NativeInput} from '../transport.mts';
export async function stageInput(host: NativeHost, wire: WireRequest, input: NativeInput, signal?: AbortSignal): Promise<void> {
  if (!(wire.value.kind === 'literature' && (input.kind === 'trace' || input.kind === 'catalog') || wire.value.kind === 'projects' && input.kind === 'projects')) throw host.error('plugin_host_profile_unsupported', '输入不属于当前原生协议。');
  const directory = host.staged?.inputDirectory?.path(); if (directory === undefined) throw host.error('plugin_host_snapshot_stage_failed', '原生输入目录不可用。');
  const identity = structuredClone(wire.value), cleanup = host.inputCleanup;
  const catalogOperation = input.kind === 'catalog' ? catalogInputOperation(input.input) : null, projectOperation = input.kind === 'projects' ? projectInputOperation(input.input) : null;
  host.payloadInflight = catalogOperation !== null || projectOperation !== null;
  host.inputStaging = new OwnedTask(async () => {
    if (identity.kind === 'literature' && input.kind === 'trace') return InputLease.stage(directory, identity.request, input.input, cleanup);
    if (identity.kind === 'literature' && input.kind === 'catalog') return InputLease.stageCatalog(directory, identity.request, input.input, cleanup);
    if (identity.kind === 'projects' && input.kind === 'projects') return InputLease.stageProjects(directory, identity.request, input.input, cleanup);
    throw host.error('plugin_host_profile_unsupported', '输入不属于当前原生协议。');
  }, async ([lease]) => {await lease.clear();}, () => cleanup.record('Other'));
  const task = host.inputStaging; let prepared;
  try {prepared = await task.take(signal);} catch (cause) {if (signal?.aborted || cause instanceof NativeHostError) throw cause; throw host.error('plugin_host_snapshot_stage_failed', '原生输入准备任务未完成。');}
  host.inputStaging = null; const [lease, reference] = prepared; host.inputLease = lease;
  if (wire.value.kind === 'literature') wire.value = {...wire.value, request: {...wire.value.request, body: catalogOperation === null ? {kind: 'decideNoteTrace', snapshot: reference} : {kind: 'catalog', operation: catalogOperation, snapshot: reference}}};
  else if (wire.value.kind === 'projects') {
    if (projectOperation === null) throw host.error('plugin_host_profile_unsupported', '写作输入阶段不匹配。');
    wire.value = {...wire.value, request: {...wire.value.request, body: {kind: 'projects', operation: projectOperation, snapshot: reference}}};
  } else throw host.error('plugin_host_profile_unsupported', '当前协议不接受快照输入。');
}
export async function clearInput(host: NativeHost): Promise<string | null> {
  if (host.payloadInflight) return host.inputCleanup.failure();
  if (host.inputLease !== null) {try {await host.inputLease.clear(); host.inputLease = null;} catch { /* The actual lease records its cleanup failure. */ }}
  return host.inputCleanup.failure();
}
export async function finishInput(host: NativeHost): Promise<void> {
  await host.finishPayloadRead(); const task = host.inputStaging; if (task === null) return;
  try {const [lease] = await deadline(2000, signal => task.take(signal)); host.inputStaging = null; try {await lease.clear();} catch { /* Original clear result is recorded by the cleanup owner. */ }}
  catch (cause) {host.inputStaging = null; if (cause instanceof NativeWaitTimeout) {task.abort(); host.inputCleanup.record('TimedOut');} else host.inputCleanup.record('Other');}
}
