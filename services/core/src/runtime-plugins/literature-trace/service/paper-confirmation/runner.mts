// Original paper_confirmation/runner.rs. Accepted operation, exact observed-rule replay, and four original commands.
import type {PaperConfirmationRequestV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation';
import {PaperConfirmationInputV1Serde, type PaperConfirmationInputV1, type PaperConfirmationDecisionV1, type PaperConfirmationResultV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {AiError, type AiFailureDetails} from '../../../../ai/error.mts';
import {Flow, Failure, FailureCause, type DecisionOrigin} from '../../../../ai/structured-resource-validation/flow.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import {runMut} from '../../../../data-interface/guarded-transaction.mts';
import {PluginDataError} from '../../../../data-interface/plugin-resources.mts';
import {ConfirmationRepository, ConfirmationResources, ConfirmationState, type ConfirmationPolicy, type ConfirmationResult} from '../../../literature-paper-confirmation/index.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {NativeHostError} from '../../../native/index.mts';
import type {RuntimePluginError} from '../../../index.mts';
import * as package_ from '../../../native/package.mts';
import {LiteratureTraceService} from '../../service.mts';
import * as template from '../analysis-workflow/template.mts';
import {paperConfirmationStage, stageName} from '../paper-confirmation.mts';
interface Observation {input: PaperConfirmationInputV1; encoded: string; result: PaperConfirmationResultV1; origin: DecisionOrigin;}
export class Policy implements ConfirmationPolicy<PaperConfirmationInputV1> {
  observations: Observation[] = []; lastOrigin: DecisionOrigin | null = null;
  decide(input: PaperConfirmationInputV1): PaperConfirmationDecisionV1 {
    const previous = this.observations.find(entry => sameRule(entry.input, input)); if (previous === undefined) throw Flow.need<AiError, PaperConfirmationInputV1>(input);
    let encoded; try {encoded = encodePayload(input, PaperConfirmationInputV1Serde);} catch {throw Flow.original(template.identified('plugin_host_source_input_invalid', '确认来源无法编码。', previous.origin));}
    if (encoded !== previous.encoded) throw Flow.original(template.identified('plugin_host_source_changed', `确认的 ${stageName(input)} 来源已变化，请重新载入。`, previous.origin));
    if ('Err' in previous.result) throw Flow.fail(new Failure(AiError.fromCandidateValidation(previous.result.Err), FailureCause.NativeRejection({...previous.origin})));
    return structuredClone(previous.result.Ok);
  }
  explicitSettlement(): boolean {return true;}
  completeModule(): void {this.observations = []; this.lastOrigin = null;}
}
export function sameRule(left: PaperConfirmationInputV1, right: PaperConfirmationInputV1): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'request' && right.kind === 'request') return left.request.kind === right.request.kind;
  if (left.kind === 'undoReplayKey' && right.kind === 'undoReplayKey') return left.paper === right.paper;
  if (left.kind === 'overviewField' && right.kind === 'overviewField') return left.field.field === right.field.field;
  if (left.kind === 'unit' && right.kind === 'unit') return left.scopeKey === right.scopeKey && left.input.kind === right.input.kind;
  if (left.kind === 'metadataSource' && right.kind === 'metadataSource') return left.fieldName === right.fieldName;
  return true;
}
type Completed = {ok: true; value: ConfirmationResult} | {ok: false; error: AiError};
export async function paperConfirmation(owner: LiteratureTraceService, store: AppStore, key: string, request: PaperConfirmationRequestV1): Promise<ConfirmationResult> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await confirmationOwned(owner, store, key, request)};} catch (cause) {if (cause instanceof AiError) return {Err: cause}; throw cause;}}).take();} catch {throw unsettled(key);}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
async function confirmationOwned(owner: LiteratureTraceService, store: AppStore, key: string, request: PaperConfirmationRequestV1): Promise<ConfirmationResult> {
  available(owner); const lifetime = await owner.doiOperations.read();
  try {
    available(owner); let loaded;
    try {loaded = await new OwnedTask(async () => {
      try {
        // Original admission acquired storage before validating any command parameters.
        let db; try {db = await store.connection();} catch (cause) {throw AiError.fromStorage(cause);} await db.close();
        let accepted; try {accepted = await package_.acceptPaperConfirmation(owner.catalog, key);} catch (cause) {throw template.technical(cause as NativeHostError);}
        try {return {Ok: await ConfirmationResources.load(owner.catalog, accepted)};} catch (cause) {throw template.technical(resourceError(cause as RuntimePluginError, key));}
      } catch (cause) {if (cause instanceof AiError) return {Err: cause}; throw cause;}
    }).take();} catch {throw unsettled(key);}
    if ('Err' in loaded) throw loaded.Err;
    if (process.platform === 'win32') throw template.technical(LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。').package(key));
    const slot = await owner.hostMutex.acquire();
    try {
      available(owner); let result;
      try {
        const host = await owner.ensureHost(key); let policy = new Policy(), state = new ConfirmationState(); let completed: Completed;
        for (;;) {
          owner.available(); let joined;
          try {joined = await new OwnedTask(async () => {
            let result;
            let db; try {db = await store.connection();} catch (cause) {return [policy, state, {ok: false, error: Flow.original(AiError.fromStorage(cause))}] as const;}
            try {
              result = await runMut(db, async raw => {
                let result; try {result = {ok: true, value: await new ConfirmationRepository(raw, loaded.Ok!, policy).execute(structuredClone(request), state)} as const;} catch (cause) {if (!(cause instanceof Flow)) throw cause; result = {ok: false, error: cause} as const;}
                const unknown = raw.inTransaction || !result.ok && result.error.kind === 'fail' && result.error.failure.error.code() === 'data_operation_outcome_unknown';
                return {value: result, unknown};
              });
            } finally {await db.close();}
            return [policy, state, result] as const;
          }).take();} catch {completed = {ok: false, error: unsettled(key)}; break;}
          policy = joined[0]; state = joined[1]; const attempt = joined[2];
          if (attempt.ok) {completed = {ok: true, value: attempt.value}; break;}
          if (attempt.error.kind === 'fail') {completed = {ok: false, error: failed(attempt.error.failure, key, policy.lastOrigin)}; break;}
          const input = attempt.error.need; let encoded;
          try {encoded = encodePayload(input, PaperConfirmationInputV1Serde);} catch {throw host.error('plugin_host_source_input_invalid', '确认来源无法编码。');}
          const [decision, origin] = await paperConfirmationStage(owner, host, key, structuredClone(input));
          policy.lastOrigin = {...origin}; policy.observations.push({input, encoded, result: decision, origin});
        }
        result = {Ok: completed!};
      } catch (cause) {result = {Err: cause as NativeHostError};}
      let finished: Completed; try {finished = await owner.finishDomain(result);} catch (cause) {throw template.technical(cause as NativeHostError);}
      if (!finished.ok) throw finished.error; return finished.value;
    } finally {slot.release();}
  } finally {lifetime.release();}
}
function available(owner: LiteratureTraceService): void {try {owner.available();} catch (cause) {throw template.technical(cause as NativeHostError);}}
function resourceError(error: RuntimePluginError, key: string): NativeHostError {
  const native = LiteratureTraceService.error(error.code, error.message).package(key), path = error.resourcePath;
  const resource = path?.startsWith('data/') && path.endsWith('.v1.sql') ? path.slice(5, -7) : null;
  if (resource !== null && (resource.startsWith('paper-confirmation-') || ['reading-unit-accepted-insert', 'reading-unit-accepted-evidence', 'nal-bootstrap-research-revision-insert'].includes(resource))) {
    const cause = new PluginDataError('plugin_data_resource_unavailable', '确认操作的固定存储资源不可用。', key, `literature.${resource}`, 1, 'resource'); cause.safeCause = error.code; native.dataError = cause;
  }
  return native;
}
function failed(failure: Failure<AiError>, key: string, last: DecisionOrigin | null): AiError {
  const cause = failure.cause;
  if (cause.kind === 'nativeRejection') return template.rejected(failure.error, cause.origin);
  if (cause.kind === 'sourceDatabase') {
    const code = failure.error.code(), native = LiteratureTraceService.error(code, failure.error.userMessage()).package(key);
    if (last !== null) {native.instanceId = last.instanceId; native.requestId = last.nativeRequestId;}
    native.paperConfirmation = {phase: cause.error.phase, outcome: 'notStarted', objectId: null, revision: null, databaseError: cause.error, rollbackError: null};
    return new AiError('NativeWorkflow', {code, failure: native});
  }
  const error = failure.error;
  if (error.kind === 'NativeWorkflow') {const native = (error.detail as AiFailureDetails).failure!; native.packageKey ??= key; if (last !== null) {native.instanceId ??= last.instanceId; native.requestId ??= last.nativeRequestId;}}
  else if (last !== null) return template.rejected(error, last);
  return error;
}
export function unsettled(key: string): AiError {
  const failure = LiteratureTraceService.error('plugin_host_source_worker_unsettled', '确认操作未确认完成，请核对原批次和幂等键。').package(key);
  failure.paperConfirmation = {phase: 'execution', outcome: 'unknown', objectId: null, revision: null, databaseError: null, rollbackError: null};
  return new AiError('NativeWorkflow', {code: 'data_operation_outcome_unknown', failure});
}
