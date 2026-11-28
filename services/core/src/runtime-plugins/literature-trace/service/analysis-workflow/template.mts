// Original core/runtime_plugins/literature_trace/service/analysis_workflow/template.rs, Workbench c54f796.
import {traceError} from '../../service-error.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {analysisWorkflowDecision} from '../analysis-workflow.mts';
import {AiError} from '../../../../ai/error.mts';
import {TemplateFacts} from '../../../../ai/template-facts.mts';
import {StorageError} from '../../../../storage/error.mts';
import type {PaperTemplateRef} from '../../../../ai/candidate-contracts.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import type {DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {TemplateResolution, type CapturedTemplate} from './template/capture.mts';
export {TemplateResolution, type CapturedTemplate} from './template/capture.mts';

export async function resolveAnalysisTemplate(owner: LiteratureTraceService, store: AppStore, key: string, paper: string, reference: PaperTemplateRef) {
  const resolution = new TemplateResolution();
  // Two resource or three legacy decisions, followed by one complete recheck.
  for (let i = 0; i < 4; i++) {
    try {owner.available();} catch (cause) {throw technical(cause);}
    const captured = await captureTemplate(resolution, store, key, paper, reference);
    if (captured.kind === 'Resolved') return captured.profile;
    let decision, origin;
    try {[decision, origin] = await analysisWorkflowDecision(owner, key, {kind: 'template', input: captured.input});}
    catch (cause) {throw technical(cause);}
    if (decision.kind !== 'template') throw identified('plugin_host_response_mismatch', '阅读模板结果种类不匹配。', origin);
    resolution.record(captured.input, decision.decision, origin);
  }
  throw technical(traceError('plugin_host_response_mismatch', '阅读模板决定未在原有限步骤内完成。').package(key));
}

async function captureTemplate(resolution: TemplateResolution, store: AppStore, key: string, paper: string, reference: PaperTemplateRef): Promise<CapturedTemplate> {
  const task = new OwnedTask(async () => {
    let db;
    try {db = await store.connection();}
    catch (cause) {if (!(cause instanceof StorageError)) throw cause; return {Err: AiError.fromStorage(cause)} as const;}
    try {
      try {return {Ok: await resolution.capture(new TemplateFacts(db.raw), paper, reference)} as const;}
      catch (cause) {
        if (cause instanceof AiError) return {Err: cause} as const;
        if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' && /^SQLITE_[A-Z_]+$/u.test(cause.code)) return {Err: AiError.fromDatabase(cause)} as const;
        throw cause;
      }
    } finally {await db.close();}
  });
  let result;
  try {result = await task.take();}
  catch {throw technical(traceError('plugin_host_source_worker_unsettled', '阅读模板读取未确认完成。').package(key));}
  if ('Err' in result) throw result.Err;
  return result.Ok;
}

export function technical(failure: unknown): AiError {
  if (!(failure instanceof NativeHostError)) throw failure;
  return new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure});
}
export function identified(code: string, message: string, origin: DecisionOrigin): AiError {
  const failure = traceError(code, message).package(origin.packageKey);
  failure.instanceId = origin.instanceId; failure.requestId = origin.nativeRequestId;
  return technical(failure);
}
export function rejected(error: unknown, origin: DecisionOrigin): AiError {
  const converted = error instanceof AiError ? error : isCandidateValidationError(error) ? AiError.fromCandidateValidation(error) : AiError.fromAnalysisWorkflow(error);
  const failure = traceError(converted.code(), String(converted)).package(origin.packageKey);
  failure.instanceId = origin.instanceId; failure.requestId = origin.nativeRequestId;
  return new AiError('NativeWorkflow', {code: converted.code(), failure});
}
function isCandidateValidationError(value: unknown): value is CandidateValidationError {return value !== null && typeof value === 'object' && (value as Record<string, unknown>).kind === 'invalidInput' && typeof (value as Record<string, unknown>).detail === 'string';}
