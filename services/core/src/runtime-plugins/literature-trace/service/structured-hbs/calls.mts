// Original structured_hbs/calls.rs. Pure decisions remain bound to the original input and completed request identity.
import {traceError} from '../../service-error.mts';
import {isDeepStrictEqual} from 'node:util';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {EditableTemplateInputV1} from '@research-assistant/workbench-backend-sdk/editable-template';
import type {StructuredValidationInputV1} from '@research-assistant/workbench-backend-sdk/structured-validation';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import type {HbsOutcome} from '../../../../hbs-storage/boundary.mts';
import {HbsOperationError} from '../../../literature-hbs/failure.mts';
import {OperationError} from '../../../literature-hbs/operation.mts';
import type {NativeHostError} from '../../../native/index.mts';
import type {LiteratureTraceService} from '../../service.mts';
export interface Before {value: readonly [string, string] | null}
export async function editableTemplateDecision(owner: LiteratureTraceService, key: string, input: EditableTemplateInputV1, before: Before): Promise<readonly [SerdeResult<JsonValue, string>, DecisionOrigin]> {
  const [output, origin] = await structuredCall(owner, key, {kind: 'validateEditableTemplate', input: structuredClone(input)}, before);
  if (output.kind !== 'editableTemplate') throw outputError(owner, '可编辑模板校验结果种类不匹配。');
  if (!isDeepStrictEqual(output.outcome.input, input)) throw outputError(owner, '可编辑模板校验与原输入不匹配。');
  const decision = output.outcome.decision;
  if (decision.status === 'rejected') return [{Err: decision.message}, origin];
  let value, submitted;
  try {value = decodeJsonValue(Buffer.from(decision.canonicalJson));} catch {throw outputError(owner, '可编辑模板校验返回无效 JSON。');}
  try {submitted = decodeJsonValue(Buffer.from(input.candidateJson));} catch {throw outputError(owner, '可编辑模板校验输入不是 JSON。');}
  // Binding only: the Native validator may accept or reject, but never rewrite submitted input.
  if (!isDeepStrictEqual(value, submitted)) throw outputError(owner, '可编辑模板校验改变了原输入。');
  return [{Ok: value}, origin];
}
async function structuredCall(owner: LiteratureTraceService, key: string, input: CatalogInput, before: Before): Promise<readonly [CatalogOutput, DecisionOrigin]> {
  try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
  const host = await owner.ensureHost(key); before.value = host.requestIdentity();
  try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(key);}
  let output: CatalogOutput;
  try {output = await host.catalogCall(input, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭结构化校验。'); throw cause;}
  const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '结构化校验缺少已完成请求身份。');
  return [output, {packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]}];
}
export async function hbsDecision(owner: LiteratureTraceService, key: string, input: StructuredValidationInputV1, before: Before): Promise<readonly [SerdeResult<JsonValue, CandidateValidationError>, DecisionOrigin]> {
  const [output, origin] = await structuredCall(owner, key, {kind: 'validateStructured', input: structuredClone(input)}, before);
  if (output.kind !== 'structuredValidation') throw outputError(owner, '结构化校验结果种类不匹配。');
  const outcome = output.outcome; if (!isDeepStrictEqual(outcome.input, input)) throw outputError(owner, '结构化校验与原输入不匹配。');
  if (outcome.status === 'rejected') return [{Err: outcome.error}, origin];
  try {return [{Ok: decodeJsonValue(Buffer.from(outcome.canonicalJson))}, origin];} catch {throw outputError(owner, '结构化校验返回无效规范化 JSON。');}
}
export async function unreviewedSelection(owner: LiteratureTraceService, key: string, input: UnreviewedSelectionInputV1, before: Before): Promise<readonly string[]> {
  const [output] = await structuredCall(owner, key, {kind: 'selectUnreviewedFields', input: structuredClone(input)}, before);
  if (output.kind !== 'unreviewedFields') throw outputError(owner, '未校验字段选择结果种类不匹配。');
  const selection = output.selection; if (!isDeepStrictEqual(selection.input, input)) throw outputError(owner, '未校验字段选择与原输入不匹配。');
  let pending = 0;
  for (const field of selection.selectedFieldIds) {while (pending < input.pendingFieldIds.length && input.pendingFieldIds[pending] !== field) pending++; if (pending === input.pendingFieldIds.length) throw outputError(owner, '未校验字段选择超出本次字段范围。'); pending++;}
  return selection.selectedFieldIds;
}
export async function finishStructuredFailure(owner: LiteratureTraceService, key: string, before: Before, error: NativeHostError, outcome: HbsOutcome): Promise<OperationError> {
  try {await owner.finishDomain({Err: error}); return OperationError.unknown();} catch (cause) {
    const finished = cause as NativeHostError, identity = before.value;
    if (identity !== null && finished.instanceId === identity[0] && finished.requestId === identity[1]) finished.requestId = null;
    return OperationError.existing(HbsOperationError.native(finished.package(key), 'validation', outcome));
  }
}
function outputError(owner: LiteratureTraceService, message: string): NativeHostError {return owner.host?.error('plugin_host_response_mismatch', message) ?? traceError('plugin_host_response_mismatch', message);}
