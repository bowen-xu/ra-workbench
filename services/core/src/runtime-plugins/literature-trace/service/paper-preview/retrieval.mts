import {traceRuntimeError} from '../../service-error.mts';
// Original paper_preview/retrieval.rs. One finite paper trace exchange on the managed owner.
import {isDeepStrictEqual as equal} from 'node:util';
import {ORIGINAL_MARK_SENT} from '@research-assistant/workbench-backend-sdk/retrieval-trace';
import type {DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import {TraceResources, PreparedTrace, TraceDataError} from '../../data.mts';
import type {TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {OwnedTask} from '../../../native/owned-task.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import * as package_ from '../../../native/package.mts';
import {LiteratureTraceService} from '../../service.mts';
export async function paperTraceResources(owner: LiteratureTraceService, key: string): Promise<TraceResources> {
  const task = new OwnedTask(async () => {try {const selected = await package_.acceptPaperRetrievalTrace(owner.catalog, key); try {return {Ok: await TraceResources.load(owner.catalog, selected)} as const;} catch (cause) {throw traceRuntimeError(cause).package(key);}} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw LiteratureTraceService.error('plugin_host_resource_worker_unsettled', '论文检索资源检查未确认完成。');} if ('Err' in result) throw result.Err; return result.Ok;
}
export async function paperTraceDecision(owner: LiteratureTraceService, host: NativeHost, prepared: PreparedTrace): Promise<readonly [PreparedTrace, TraceDecision, DecisionOrigin]> {
  const capture = new OwnedTask(async () => {try {const input = prepared.paperInput(); return {Ok: [prepared, input, structuredClone(input)] as const};} catch (cause) {if (!(cause instanceof TraceDataError)) throw cause; return {Err: cause} as const;}}); let captured; try {captured = await capture.take();} catch {throw LiteratureTraceService.error('plugin_host_source_worker_unsettled', '论文检索输入检查未确认完成。');} if ('Err' in captured) throw LiteratureTraceService.error('plugin_host_source_input_invalid', '论文检索输入范围不匹配。'); const [owned, input, expected] = captured.Ok;
  owner.available(); const before = host.requestIdentity(); let output; try {try {output = await host.catalogCall({kind: 'decidePaperRetrievalTrace', input}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭论文检索来源准备。'); throw cause;}} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; const identity = host.requestIdentity(); if (identity !== null && !equal(identity, before)) {cause.instanceId = identity[0]; cause.requestId = identity[1];} else cause.requestId = null; throw cause;}
  if (output.kind !== 'paperRetrievalTrace') throw host.error('plugin_host_response_mismatch', '论文检索结果种类不匹配。'); const {input: echoed, decision} = output.outcome;
  const checked = new OwnedTask(async () => equal(echoed, expected)); let matches; try {matches = await checked.take();} catch {throw host.error('plugin_host_source_worker_unsettled', '论文检索输入回显检查未确认完成。');}
  if (!matches || decision.status === 'ready' && !equal(decision.markSent, ORIGINAL_MARK_SENT)) throw host.error('plugin_host_response_mismatch', '论文检索结果与原输入或消费后置条件不匹配。');
  const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '论文检索结果缺少本次纯决定身份。'); return [owned, decision, {packageKey: host.packageKey(), instanceId: identity[0], nativeRequestId: identity[1]}];
}
