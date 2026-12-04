// Original paper_preview/failure.rs. Preserve original public errors and safe Native/source diagnostics.
import {traceError} from '../../service-error.mts';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {PaperContextErrorSerde, paperContextErrorMessage, type PaperContextError} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {Failure, type FailureCause} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure} from '../../../../hbs-storage/boundary.mts';
import {AiError} from '../../../../ai/error.mts';
import {AnalysisSupportError} from '../../../../ai/analysis-support.mts';
import * as readingSources from '../../../../agent/reading-sources.mts';
import {HbsOperationError, NativeFailureSerde} from '../../../literature-hbs/index.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {LiteratureTraceService} from '../../service.mts';
type Boundary = BoundaryFailure<PaperContextError | readingSources.Error>;
export class Error extends globalThis.Error {
  constructor(readonly kind: 'Boundary' | 'Sources' | 'Native', readonly detail: Boundary | NativeHostError) {super('paper preview failed'); this.name = 'PaperPreviewError';}
  intoAnalysisAi(key: string): AiError {
    if (this.kind === 'Native') {const error = this.detail as NativeHostError; error.packageKey ??= key; return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error});}
    if (this.kind === 'Boundary') {const boundary = this.detail as BoundaryFailure<PaperContextError>, original = AnalysisSupportError.paperContext(boundary.failure.error).intoAiError(), error = traceError(original.code(), original.message).package(key), cause = boundary.failure.cause;
      if (cause.kind === 'original') return original; if (cause.kind === 'nativeRejection') {error.instanceId = cause.origin.instanceId; error.requestId = cause.origin.nativeRequestId;} else if (cause.kind === 'sourceData') error.dataError = cause.error; else if (cause.kind === 'sourceDatabase') error.queryDatabaseError = cause.error; else error.message += '；structured_hbs_source_unavailable'; return new AiError('NativeWorkflow', {code: original.code(), failure: error});}
    const error = traceError('plugin_host_response_mismatch', '分析资料读取结果种类不匹配。').package(key); return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error});
  }
  static domain(error: PaperContextError): Error {return new Error('Boundary', new BoundaryFailure(Failure.original(error), 'read', 'notStarted'));}
  static sources(error: readingSources.Error): Error {return Error.sourceFailure(Failure.original(error));}
  static sourceFailure<E>(failure: Failure<E>): Error {return new Error('Sources', new BoundaryFailure(failure.mapError(error => error instanceof readingSources.Error ? error : readingSources.previewError(error)), 'read', 'notStarted'));}
  needsRecovery(): boolean {return this.kind !== 'Native' && (this.detail as Boundary).needsRecovery();}
  static unsettled(): Error {return new Error('Native', traceError('plugin_host_paper_preview_worker_unsettled', '论文预览工作未确认结算，请核对原快照后重试。'));}
  static mismatch(): Error {return new Error('Native', traceError('plugin_host_response_mismatch', '论文快照读取结果与本次操作不符。'));}
  intoWireWithPackage(key: string): JsonValue {if (this.kind === 'Native') (this.detail as NativeHostError).packageKey ??= key; return this.intoWire();}
  intoWire(): JsonValue {
    let value: JsonValue; if (this.kind === 'Native') value = (this.detail as NativeHostError).toJSON();
    else if (this.kind === 'Boundary') value = boundaryWire(this.detail as BoundaryFailure<PaperContextError>, error => writeShape(PaperContextErrorSerde.shape, error), paperContextErrorMessage);
    else value = boundaryWire(this.detail as BoundaryFailure<readingSources.Error>, error => writeShape(readingSources.ErrorSerde.shape, error), error => error.message);
    return isJsonObject(value) ? {...value, paperContextOperation: 'preview'} : value;
  }
}
function boundaryWire<E>(error: BoundaryFailure<E>, encode: (error: E) => JsonValue, display: (error: E) => string): JsonValue {const code = encode(error.failure.error), [message, diagnostic] = HbsOperationError.boundary(new BoundaryFailure(error.failure.mapError(display), error.phase, error.outcome, error.rollbackError)).intoWire(); return diagnostic === null ? code : {code, message, nativeFailure: writeShape(NativeFailureSerde.shape, diagnostic)};}
