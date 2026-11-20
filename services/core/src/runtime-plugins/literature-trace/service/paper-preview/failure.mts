// Original paper_preview/failure.rs. Preserve original public errors and safe Native/source diagnostics.
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {PaperContextErrorSerde, paperContextErrorMessage, type PaperContextError} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {Failure, type FailureCause} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure, type HbsOutcome} from '../../../../hbs-storage/boundary.mts';
import {AiError} from '../../../../ai/error.mts';
import {AnalysisSupportError} from '../../../../ai/analysis-support.mts';
import {SqlImmediateFailure} from '../../../../data-interface/sql-immediate/types.mts';
import * as readingSources from '../../../../agent/reading-sources.mts';
import * as readingSubmission from '../../../../agent/reading-submission.mts';
import {HbsOperationError, NativeFailureSerde} from '../../../literature-hbs/index.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import {LiteratureTraceService} from '../../service.mts';
type Boundary = BoundaryFailure<PaperContextError | readingSources.Error | readingSubmission.Error>;
export class Error extends globalThis.Error {
  constructor(readonly kind: 'Boundary' | 'Sources' | 'Submission' | 'PaperHost' | 'Native', readonly detail: Boundary | NativeHostError, readonly outcome?: HbsOutcome) {super('paper preview failed'); this.name = 'PaperPreviewError';}
  intoAnalysisAi(key: string): AiError {
    if (this.kind === 'Native') {const error = this.detail as NativeHostError; error.packageKey ??= key; return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error});}
    if (this.kind === 'Boundary') {const boundary = this.detail as BoundaryFailure<PaperContextError>, original = AnalysisSupportError.paperContext(boundary.failure.error).intoAiError(), error = LiteratureTraceService.error(original.code(), original.message).package(key), cause = boundary.failure.cause;
      if (cause.kind === 'original') return original; if (cause.kind === 'nativeRejection') {error.instanceId = cause.origin.instanceId; error.requestId = cause.origin.nativeRequestId;} else if (cause.kind === 'sourceData') error.dataError = cause.error; else if (cause.kind === 'sourceDatabase') error.queryDatabaseError = cause.error; else error.message += '；structured_hbs_source_unavailable'; return new AiError('NativeWorkflow', {code: original.code(), failure: error});}
    const error = LiteratureTraceService.error('plugin_host_response_mismatch', '分析资料读取结果种类不匹配。').package(key); return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error});
  }
  static domain(error: PaperContextError): Error {return new Error('Boundary', new BoundaryFailure(Failure.original(error), 'read', 'notStarted'));}
  static sources(error: readingSources.Error): Error {return Error.sourceFailure(Failure.original(error));}
  static sourceFailure<E>(failure: Failure<E>): Error {return new Error('Sources', new BoundaryFailure(failure.mapError(error => error instanceof readingSources.Error ? error : readingSources.previewError(error)), 'read', 'notStarted'));}
  static sqlFailure(failure: Failure<SqlImmediateFailure>, phase: string): Error {const outcome: HbsOutcome = failure.error.kind === 'Unknown' ? 'unknown' : phase === 'write' && failure.cause.kind !== 'original' ? 'rolledBack' : 'notStarted'; return new Error('Submission', new BoundaryFailure(failure.mapError(readingSubmission.storageError), phase, outcome));}
  static paperUnsettled(): Error {return new Error('PaperHost', LiteratureTraceService.error('plugin_host_paper_submission_worker_unsettled', '论文提交工作未确认结算，请核对原请求与回执后重试。'), 'unknown');}
  needsRecovery(): boolean {if (this.kind === 'Native') return false; if (this.kind === 'PaperHost') return this.outcome === 'unknown'; return (this.detail as Boundary).needsRecovery();}
  static unsettled(): Error {return new Error('Native', LiteratureTraceService.error('plugin_host_paper_preview_worker_unsettled', '论文预览工作未确认结算，请核对原快照后重试。'));}
  static mismatch(): Error {return new Error('Native', LiteratureTraceService.error('plugin_host_response_mismatch', '论文快照读取结果与本次操作不符。'));}
  intoWireWithPackage(key: string): JsonValue {if (this.kind === 'Native') (this.detail as NativeHostError).packageKey ??= key; return this.intoWire();}
  intoWire(): JsonValue {
    let value: JsonValue; if (this.kind === 'Native' || this.kind === 'PaperHost') value = (this.detail as NativeHostError).toJSON();
    else if (this.kind === 'Submission') value = writeShape(readingSubmission.ErrorSerde.shape, (this.detail as BoundaryFailure<readingSubmission.Error>).failure.error);
    else if (this.kind === 'Boundary') value = boundaryWire(this.detail as BoundaryFailure<PaperContextError>, error => writeShape(PaperContextErrorSerde.shape, error), paperContextErrorMessage);
    else value = boundaryWire(this.detail as BoundaryFailure<readingSources.Error>, error => writeShape(readingSources.ErrorSerde.shape, error), error => error.message);
    return isJsonObject(value) ? {...value, paperContextOperation: 'preview'} : value;
  }
  intoSubmissionError(key: string, request: readingSubmission.PrepareRequest): readingSubmission.Error {
    if (this.kind === 'Native') return new Error('PaperHost', this.detail, 'notStarted').intoSubmissionError(key, request);
    if (this.kind === 'PaperHost') {const error = this.detail as NativeHostError; error.packageKey ??= key; const unknown = this.outcome === 'unknown', original = unknown ? readingSubmission.Error.workerUnsettled(request) : new readingSubmission.Error('Unavailable'); const [message, diagnostic] = HbsOperationError.native(error, 'execution', this.outcome!).intoWire(); return readingSubmission.SourceFailure.attach(original, message, diagnostic, unknown ? null : error.code, request);}
    const boundary = this.detail as Boundary; if (this.kind === 'Boundary') return new Error('Submission', new BoundaryFailure(boundary.failure.mapError(readingSubmission.previewError), boundary.phase, boundary.outcome, boundary.rollbackError)).intoSubmissionError(key, request);
    if (this.kind === 'Sources') return new Error('Submission', new BoundaryFailure(boundary.failure.mapError(() => new readingSubmission.Error('Unavailable')), boundary.phase, boundary.outcome, boundary.rollbackError)).intoSubmissionError(key, request);
    const original = boundary.failure.error as readingSubmission.Error, [message, diagnostic] = HbsOperationError.boundary(new BoundaryFailure(boundary.failure.mapError(String), boundary.phase, boundary.outcome, boundary.rollbackError)).intoWire(); return readingSubmission.SourceFailure.attach(original, message, diagnostic, null, request);
  }
}
function boundaryWire<E>(error: BoundaryFailure<E>, encode: (error: E) => JsonValue, display: (error: E) => string): JsonValue {const code = encode(error.failure.error), [message, diagnostic] = HbsOperationError.boundary(new BoundaryFailure(error.failure.mapError(display), error.phase, error.outcome, error.rollbackError)).intoWire(); return diagnostic === null ? code : {code, message, nativeFailure: writeShape(NativeFailureSerde.shape, diagnostic)};}
