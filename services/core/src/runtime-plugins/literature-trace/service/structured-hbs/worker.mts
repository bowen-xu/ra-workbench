// Original structured_hbs/worker.rs. Retained for Agent text-tools structured write.
import type {Connection} from '../../../../storage/connection.mts';
import type {AppStore} from '../../../../storage/app-store.mts';
import {runMut} from '../../../../data-interface/guarded-transaction.mts';
import {Failure, FailureCause, type FailureCause as Cause} from '../../../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, BoundaryFailure, message, type HbsNeed, type HbsOutcome, type Outcome} from '../../../../hbs-storage/boundary.mts';
import * as resources from '../../../../structured-resources.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import {RuntimeHbsSources} from '../../../literature-hbs/policy.mts';
import {OperationError, operationError, mapBoundary, type OperationFailure, type StructuredOperation, type StructuredOutput} from '../../../literature-hbs/operation.mts';
type Attempt = readonly [RuntimeHbsSources, Outcome<StructuredOutput, BoundaryError<HbsNeed, OperationFailure>>];
function failure(message: string, phase: string, outcome: HbsOutcome, cause: Cause): BoundaryFailure<OperationFailure> {return new BoundaryFailure(new Failure({kind: 'hbs', error: message}, cause), phase, outcome);}
export async function attemptOperation(store: AppStore, _id: string, operation: StructuredOperation, sources: RuntimeHbsSources): Promise<Attempt> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await run(store, operation, sources)};} catch (cause) {if (cause instanceof OperationError) return {Err: cause}; throw cause;}}).take();} catch {throw OperationError.unknown();}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
async function run(store: AppStore, operation: StructuredOperation, sources: RuntimeHbsSources): Promise<Attempt> {
  let db; try {db = await store.connection();} catch (cause) {throw operationError(failure(message(cause), 'begin', 'notStarted', FailureCause.Original));}
  try {
    const result = await runMut(db, async raw => {
      let result: Outcome<StructuredOutput, BoundaryError<HbsNeed, OperationFailure>>;
      try {result = {ok: true, value: await execute(operation, sources, raw)};} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; result = {ok: false, error: cause};}
      const recovery = raw.inTransaction || (!result.ok && result.error.kind === 'failure' && result.error.failure.needsRecovery());
      if (recovery) {if (!result.ok && result.error.kind === 'failure') result.error.failure.outcome = 'unknown'; else result = {ok: false, error: BoundaryError.failure(failure('MODEL_STORAGE_ERROR：结构化事务未确认结算。', 'execution', 'unknown', FailureCause.Original))};}
      return {value: result, unknown: recovery};
    });
    return [sources, result];
  } finally {await db.close();}
}
async function execute(operation: StructuredOperation, sources: RuntimeHbsSources, db: Connection): Promise<StructuredOutput> {
  try {
    return {kind: 'write', result: await resources.writeWith(sources, db, structuredClone(operation.input))};
  } catch (cause) {if (cause instanceof BoundaryError) throw mapBoundary(cause, error => ({kind: 'resource', error})); throw cause;}
}
