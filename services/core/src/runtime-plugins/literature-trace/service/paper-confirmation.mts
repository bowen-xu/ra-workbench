// Original service/paper_confirmation.rs. Finite policy exchange on the existing selected literature host.
import {traceError} from '../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import {PaperConfirmationInputV1Serde, PaperConfirmationResultV1Serde, paperConfirmationMatchesResult, type PaperConfirmationInputV1, type PaperConfirmationResultV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/wire';
import {encodePayload, decodePayload, PaperContextCodecError} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {DecisionOrigin} from '../../../ai/structured-resource-validation/flow.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {NativeHost} from '../../native/transport.mts';
import type {NativeHostError} from '../../native/index.mts';
import type {LiteratureTraceService} from '../service.mts';
export {paperConfirmation} from './paper-confirmation/runner.mts';
export async function paperConfirmationStage(owner: LiteratureTraceService, host: NativeHost, key: string, input: PaperConfirmationInputV1): Promise<readonly [PaperConfirmationResultV1, DecisionOrigin]> {
  const phase = stageName(input); let encoded;
  try {encoded = await new OwnedTask(async () => {try {return {Ok: encodePayload(input, PaperConfirmationInputV1Serde)};} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: cause}; throw cause;}}).take();} catch {throw host.error('plugin_host_source_worker_unsettled', '字段确认输入编码未确认完成。');}
  if ('Err' in encoded) throw host.error('plugin_host_source_input_invalid', '字段确认输入无法编码。');
  const expected = encoded.Ok!; owner.available(); const before = host.requestIdentity(); let output;
  try {output = await host.catalogCall({kind: 'preparePaperConfirmation', input: {cborBase64: expected}}, 60_000, owner.stopped.signal);} catch (cause) {
    const error = owner.stopped.signal.aborted ? traceError('plugin_host_stopping', '应用正在关闭字段确认。') : cause as NativeHostError;
    const identity = host.requestIdentity(); if (identity !== null && !isDeepStrictEqual(identity, before)) {error.instanceId = identity[0]; error.requestId = identity[1];} else error.requestId = null;
    throw error;
  }
  if (output.kind !== 'paperConfirmation') throw host.error('plugin_host_response_mismatch', '字段确认结果种类不匹配。');
  let checked;
  try {checked = await new OwnedTask(async () => {
    if (output.outcome.input.cborBase64 !== expected) return {Err: 'input_echo'};
    let input; try {input = decodePayload(expected, PaperConfirmationInputV1Serde);} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: `input_decode ${cause.message}`}; throw cause;}
    let result; try {result = decodePayload(output.outcome.resultCborBase64, PaperConfirmationResultV1Serde);} catch (cause) {if (cause instanceof PaperContextCodecError) return {Err: `result_decode ${cause.message}`}; throw cause;}
    return paperConfirmationMatchesResult(input, result) ? {Ok: result} : {Err: 'decision_kind'};
  }).take();} catch {throw host.error('plugin_host_source_worker_unsettled', '字段确认结果解码未确认完成。');}
  if ('Err' in checked) throw host.error('plugin_host_response_mismatch', `字段确认的 ${phase} 结果与本次输入不匹配。校验 ${checked.Err}。`);
  const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '字段确认结果缺少本次身份。');
  return [checked.Ok!, {packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]}];
}
export function stageName(input: PaperConfirmationInputV1): string {
  switch (input.kind) {
    case 'request': case 'overviewReplay': case 'overviewCandidate': case 'overviewFields': case 'overviewField': case 'undoBatchKey': case 'undoReplayKey': case 'resetField': case 'resetEligibility': case 'resetState': case 'unit': case 'paperReplay': case 'paperExists': case 'paperTarget': case 'metadataSource': return input.kind;
  }
}
