// Original settlement.rs. Reuse the existing HBS suspension, confirmed rollback and recovery fence.
import type {Connection} from '../../storage/connection.mts';
import {AiError, type AiFailureDetails} from '../../ai/error.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, settleWith, confirmWith, type OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import {NativeHostError, NativeProfile} from '../native/index.mts';
type Settlement<P, T> = Parameters<typeof confirmWith<P, T, AiError>>[1];
export function settle<P, T>(tx: OwnedTransaction, result: Outcome<T, Flow<AiError, P>>, explicit: boolean): Promise<Settlement<P, T>> {return settleWith(tx, result, 'write', explicit, true, cause => AiError.fromDatabase(cause as Error), () => new AiError('TemporaryUnavailable'));}
export function finish<P, T>(db: Connection, settled: Settlement<P, T>, explicit: boolean, batch: string): T {
  try {return confirmWith(db, settled, explicit, () => new AiError('TemporaryUnavailable'));} catch (cause) {
    if (!(cause instanceof BoundaryError)) throw cause;
    if (cause.kind === 'pause') throw Flow.need<AiError, P>(cause.pause.need());
    const failure = cause.failure;
    if (!explicit) throw Flow.fail(failure.failure);
    const unknown = failure.needsRecovery(), original = failure.failure.error, code = unknown ? 'data_operation_outcome_unknown' : original.code();
    let message = unknown ? `确认批次 ${batch} 的保存结果尚未确认。阶段 ${failure.phase}。原错误码 ${original.code()}。` : original.userMessage();
    const origin = failure.failure.cause;
    if (origin.kind === 'sourceDatabase') message += `。安全原因 ${origin.error}`;
    const native = original.kind === 'NativeWorkflow' ? (original.detail as AiFailureDetails).failure! : NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message);
    native.code = code; native.message = message;
    if (origin.kind === 'nativeRejection') {native.packageKey = origin.origin.packageKey; native.instanceId = origin.origin.instanceId; native.requestId = origin.origin.nativeRequestId;}
    native.paperConfirmation = {phase: failure.phase, outcome: failure.outcome, objectId: batch, revision: null, databaseError: origin.kind === 'sourceDatabase' ? origin.error : null, rollbackError: failure.rollbackError};
    throw Flow.original(new AiError('NativeWorkflow', {code, failure: native}));
  }
}
