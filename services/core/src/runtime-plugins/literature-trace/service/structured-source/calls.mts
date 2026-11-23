// Original structured_source/calls.rs. The sole public paper-context CBOR codec owns every lossless payload.
import {traceError} from '../../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodePayload, decodePayload, PaperContextCodecError, type PaperContextInputV1, type PaperContextDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {PreparedPaperContextV1Serde, SnapshotDigestInputV1Serde, SnapshotProjectionInputV1Serde, SnapshotProjectionV1Serde, PaperContextBuildInputV1Serde, type PreparedPaperContextV1, type SnapshotDigestInputV1, type SnapshotProjectionInputV1, type SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {PaperPreparationInputV1Serde, PaperPreparationDecisionV1Serde, type PaperPreparationInputV1, type PaperPreparationDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import {PaperContextPreviewInputV1Serde, PaperContextPreviewDecisionV1Serde, type PaperContextPreviewInputV1, type PaperContextPreviewDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {AiError} from '../../../../ai/error.mts';
import {Failure, FailureCause} from '../../../../ai/structured-resource-validation/flow.mts';
import type {BuildCapture} from '../../../literature-context.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import type {NativeHost} from '../../../native/transport.mts';
import {NativeHostError} from '../../../native/index.mts';
import type {LiteratureTraceService} from '../../service.mts';
export async function prepareContextStage(owner: LiteratureTraceService, host: NativeHost, input: PaperPreparationInputV1): Promise<PaperPreparationDecisionV1> {
  const kind = 'analysisSources' in input ? 4 : 'session' in input ? 0 : 'snapshotReady' in input ? 1 : 'imageIdentity' in input ? 2 : 3;
  const cborBase64 = await encodeContext(host, input, PaperPreparationInputV1Serde), output = await contextCall(owner, host, {operation: 'prepare', cborBase64});
  if (output.status !== 'prepared') throw contextMismatch(host);
  const decision = await decodeContext(host, output.decisionCborBase64, PaperPreparationDecisionV1Serde);
  if (('session' in decision && kind === 0) || ('ready' in decision && kind === 1) || ('validated' in decision && kind >= 2 && kind <= 4) || ('rejected' in decision && (kind === 0 || kind >= 2 && kind <= 4))) return decision;
  throw contextMismatch(host);
}
export async function previewContextStage(owner: LiteratureTraceService, host: NativeHost, input: PaperContextPreviewInputV1): Promise<PaperContextPreviewDecisionV1> {
  const snapshot = 'snapshot' in input, cborBase64 = await encodeContext(host, input, PaperContextPreviewInputV1Serde), output = await contextCall(owner, host, {operation: 'preview', cborBase64});
  if (output.status !== 'previewed') throw contextMismatch(host);
  const decision = await decodeContext(host, output.decisionCborBase64, PaperContextPreviewDecisionV1Serde);
  if (('validated' in decision && !snapshot) || ('previewed' in decision && snapshot) || 'rejected' in decision) return decision;
  throw contextMismatch(host);
}
async function contextCall(owner: LiteratureTraceService, host: NativeHost, input: PaperContextInputV1): Promise<PaperContextDecisionV1> {
  let request: PaperContextInputV1, expected: PaperContextInputV1;
  try {[request, expected] = await new OwnedTask(async () => [structuredClone(input), input] as const).take();} catch {throw beforeExchange(contextWorkerError(host));}
  owner.available(); const before = host.requestIdentity(); let output;
  try {output = await host.catalogCall({kind: 'preparePaperContext', input: request}, 60_000, owner.stopped.signal);} catch (cause) {
    const error = owner.stopped.signal.aborted ? traceError('plugin_host_stopping', '应用正在关闭论文来源准备。') : cause as NativeHostError;
    const identity = host.requestIdentity(); if (identity !== null && !isDeepStrictEqual(identity, before)) {error.instanceId = identity[0]; error.requestId = identity[1];} else error.requestId = null;
    throw error;
  }
  if (output.kind !== 'paperContext') throw contextMismatch(host);
  let matches: boolean; try {matches = await new OwnedTask(async () => isDeepStrictEqual(output.outcome.input, expected)).take();} catch {throw contextWorkerError(host);}
  if (!matches) throw contextMismatch(host);
  const decision = output.outcome.decision;
  if ((input.operation === 'build' && decision.status === 'built') || (input.operation === 'project' && decision.status === 'projected') || (input.operation === 'digest' && decision.status === 'digested') || (input.operation === 'preview' && decision.status === 'previewed') || (input.operation === 'prepare' && decision.status === 'prepared')) return decision;
  if (input.operation === 'project' && decision.status === 'rejected' && decision.message === '只有完成 Docling 解析的附件才能冻结论文上下文') return decision;
  if (decision.status === 'unavailable') throw host.error('plugin_host_paper_context_unavailable', '论文上下文的纯准备未完成。');
  throw contextMismatch(host);
}
export async function buildContext(owner: LiteratureTraceService, host: NativeHost, input: BuildCapture): Promise<PreparedPaperContextV1> {
  const cborBase64 = await encodeContext(host, input.input, PaperContextBuildInputV1Serde), decision = await contextCall(owner, host, {operation: 'build', cborBase64});
  if (decision.status !== 'built') throw contextMismatch(host);
  return decodeContext(host, decision.preparedCborBase64, PreparedPaperContextV1Serde);
}
export async function projectContext(owner: LiteratureTraceService, host: NativeHost, key: string, input: SnapshotProjectionInputV1): Promise<{ok: true; value: SnapshotProjectionV1} | {ok: false; error: Failure<AiError>}> {
  const cborBase64 = await encodeContext(host, input, SnapshotProjectionInputV1Serde), decision = await contextCall(owner, host, {operation: 'project', cborBase64});
  if (decision.status === 'projected') return {ok: true, value: await decodeContext(host, decision.projectionCborBase64, SnapshotProjectionV1Serde)};
  if (decision.status === 'rejected') {const identity = host.requestIdentity(); if (identity === null) throw contextMismatch(host); return {ok: false, error: new Failure(new AiError('InvalidInput', decision.message), FailureCause.NativeRejection({packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]}))};}
  throw contextMismatch(host);
}
export async function digestContext(owner: LiteratureTraceService, host: NativeHost, input: SnapshotDigestInputV1): Promise<string> {
  const cborBase64 = await encodeContext(host, input, SnapshotDigestInputV1Serde), decision = await contextCall(owner, host, {operation: 'digest', cborBase64});
  if (decision.status !== 'digested' || !/^[0-9a-f]{64}$/.test(decision.contextHash)) throw contextMismatch(host);
  return decision.contextHash;
}
async function encodeContext<T>(host: NativeHost, input: T, serde: Serde<T>): Promise<string> {
  try {return await new OwnedTask(async () => {try {return {Ok: encodePayload(input, serde)};} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: cause}; throw cause;}}).take().then(result => {if ('Err' in result) throw beforeExchange(contextCodecError(host, result.Err!)); return result.Ok!;});}
  catch (cause) {if (cause instanceof PaperContextCodecError) throw beforeExchange(contextCodecError(host, cause)); if (cause instanceof NativeHostError && cause.code === 'plugin_host_paper_context_payload_invalid') throw cause; throw beforeExchange(contextWorkerError(host));}
}
async function decodeContext<T>(host: NativeHost, payload: string, serde: Serde<T>): Promise<T> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: decodePayload(payload, serde)};} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: cause}; throw cause;}}).take();} catch {throw contextWorkerError(host);}
  if ('Err' in result) throw contextCodecError(host, result.Err!); return result.Ok!;
}
function beforeExchange(error: NativeHostError): NativeHostError {error.requestId = null; return error;}
function contextWorkerError(host: NativeHost): NativeHostError {return host.error('plugin_host_paper_context_worker_unsettled', '论文来源读取未确认结算；请核对原调用与快照，不要自动重复写入。');}
function contextMismatch(host: NativeHost): NativeHostError {return host.error('plugin_host_response_mismatch', '论文上下文纯结果与本次阶段或输入不匹配。');}
function contextCodecError(host: NativeHost, error: PaperContextCodecError): NativeHostError {return host.error('plugin_host_paper_context_payload_invalid', `paper-context payload invalid (kind=${error.kind}, offset=${error.offset === null ? 'None' : `Some(${error.offset})`})`);}
