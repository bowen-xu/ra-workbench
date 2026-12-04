// Original paper_preview/failure.rs. Preserve original public errors and safe Native diagnostics.
// The turn-source failure went with the operation that produced it (plan 5.18, third step, fifth item).
import {traceError} from '../../service-error.mts';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {PaperContextErrorSerde, paperContextErrorMessage, type PaperContextError} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {Failure, type FailureCause} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure} from '../../../../hbs-storage/boundary.mts';
import {AiError} from '../../../../ai/error.mts';
import {AnalysisSupportError} from '../../../../ai/analysis-support.mts';
import {HbsOperationError, NativeFailureSerde} from '../../../literature-hbs/index.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {LiteratureTraceService} from '../../service.mts';
type Boundary = BoundaryFailure<PaperContextError>;
export class Error extends globalThis.Error {
  constructor(readonly kind: 'Boundary' | 'Native', readonly detail: Boundary | NativeHostError) {super('paper preview failed'); this.name = 'PaperPreviewError';}
  intoAnalysisAi(key: string): AiError {
    if (this.kind === 'Native') {const error = this.detail as NativeHostError; error.packageKey ??= key; return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error});}
    const boundary = this.detail as BoundaryFailure<PaperContextError>, original = AnalysisSupportError.paperContext(boundary.failure.error).intoAiError(), error = traceError(original.code(), original.message).package(key), cause = boundary.failure.cause;
    if (cause.kind === 'original') return original; if (cause.kind === 'nativeRejection') {error.instanceId = cause.origin.instanceId; error.requestId = cause.origin.nativeRequestId;} else if (cause.kind === 'sourceData') error.dataError = cause.error; else if (cause.kind === 'sourceDatabase') error.queryDatabaseError = cause.error; else error.message += '；structured_hbs_source_unavailable'; return new AiError('NativeWorkflow', {code: original.code(), failure: error});
  }
  static domain(error: PaperContextError): Error {return new Error('Boundary', new BoundaryFailure(Failure.original(error), 'read', 'notStarted'));}
  needsRecovery(): boolean {return this.kind !== 'Native' && (this.detail as Boundary).needsRecovery();}
  static unsettled(): Error {return new Error('Native', traceError('plugin_host_paper_preview_worker_unsettled', '论文预览工作未确认结算，请核对原快照后重试。'));}
  static mismatch(): Error {return new Error('Native', traceError('plugin_host_response_mismatch', '论文快照读取结果与本次操作不符。'));}
  intoWireWithPackage(key: string): JsonValue {if (this.kind === 'Native') (this.detail as NativeHostError).packageKey ??= key; return this.intoWire();}
  intoWire(): JsonValue {
    let value: JsonValue; if (this.kind === 'Native') value = (this.detail as NativeHostError).toJSON();
    else value = boundaryWire(this.detail as BoundaryFailure<PaperContextError>, error => writeShape(PaperContextErrorSerde.shape, error), paperContextErrorMessage);
    return isJsonObject(value) ? {...value, paperContextOperation: 'preview'} : value;
  }
}
function boundaryWire<E>(error: BoundaryFailure<E>, encode: (error: E) => JsonValue, display: (error: E) => string): JsonValue {const code = encode(error.failure.error), [message, diagnostic] = HbsOperationError.boundary(new BoundaryFailure(error.failure.mapError(display), error.phase, error.outcome, error.rollbackError)).intoWire(); return diagnostic === null ? code : {code, message, nativeFailure: writeShape(NativeFailureSerde.shape, diagnostic)};}
