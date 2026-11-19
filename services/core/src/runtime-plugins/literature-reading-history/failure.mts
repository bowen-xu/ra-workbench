// Original reading_history/failure.rs; same AI error and HBS failure owner, preserving all safe identities.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiCommandError, AiError} from '../../ai/error.mts';
import type {DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import type {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import {ai as sourceFailure} from '../literature-context/failure.mts';
import {SaveOutcome} from '../literature-catalog/save.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export function nativeWire(error: NativeHostError): JsonValue {return AiCommandError.from(new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: error})).toJSON();}
export function workerFailure(mayHaveWritten: boolean): BoundaryFailure<AiError> {const failure = sourceFailure(new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_source_worker_unsettled', '旧阅读历史本地操作未确认完成，请核对原会话后重试。')})); if (mayHaveWritten) failure.outcome = 'unknown'; return failure;}
export function sourceWire(boundary: BoundaryFailure<AiError>, key: string, origin: DecisionOrigin | null): JsonValue {
  const unknown = boundary.needsRecovery(), cause = boundary.failure.cause; let error = boundary.failure.error;
  if (cause.kind === 'sourceData' && cause.error.originalSqlFailure !== undefined) error = new AiError('PluginDatabase', cause.error);
  let failure: NativeHostError;
  if (error.kind === 'NativeWorkflow') {const detail = error.detail; if (typeof detail !== 'object' || detail === null || !('failure' in detail) || !(detail.failure instanceof NativeHostError)) throw new TypeError('invalid native workflow failure'); failure = detail.failure;}
  else {const command = AiCommandError.from(error); failure = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, command.code(), command.message);}
  failure.packageKey = key; if (cause.kind === 'sourceData') failure.dataError = cause.error; if (cause.kind === 'sourceDatabase') failure.saveDatabaseError = cause.error;
  if (origin !== null) {failure.instanceId = origin.instanceId; failure.requestId = origin.nativeRequestId;}
  if (unknown) {failure.code = 'data_operation_outcome_unknown'; failure.message = '旧阅读历史操作尚未确认，请重开核对原会话。' + failure.message; failure.saveOutcome = SaveOutcome.Unknown;}
  return nativeWire(failure);
}
