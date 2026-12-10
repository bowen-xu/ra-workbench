// Original drafts/transaction.rs. Typed resource failures adapt to the unique HBS settlement/confirmation algorithm.
import type {Connection} from '../../storage/connection.mts';
import {Failure, FailureCause, Flow} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, BoundaryFailure, settleWith, confirmWith, type OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import {Error} from '../index.mts';
function projectFailure(cause: unknown, phase: string): Failure<Error> {const error = cause instanceof Error ? cause : Error.fromDatabase(cause); return new Failure(error, error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error.databaseError)) : FailureCause.Original);}
export function before<P>(cause: unknown, phase: string): BoundaryError<P, Error> {return BoundaryError.failure(new BoundaryFailure(projectFailure(cause, phase), phase, 'notStarted'));}
export function flow<P>(cause: unknown): Flow<Error, P> {if (cause instanceof Flow) return cause; return Flow.original(cause instanceof Error ? cause : Error.fromDatabase(cause));}
type Settlement<P, T> = Parameters<typeof confirmWith<P, T, Error>>[1];
export async function settle<P, T>(tx: OwnedTransaction, result: Outcome<readonly [T, boolean], Flow<Error, P>>, phase: string, explicit: boolean): Promise<Settlement<P, T>> {
  let adapted: Outcome<T, Flow<Error, P>>, commit = false;
  if (result.ok) {adapted = {ok: true, value: result.value[0]}; commit = result.value[1];}
  else {let error = result.error; if (error.kind === 'fail' && error.failure.cause.kind === 'original' && error.failure.error.kind === 'Database') error = Flow.fail(new Failure(error.failure.error, FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error.failure.error.databaseError)))); adapted = {ok: false, error};}
  return settleWith(tx, adapted, phase, explicit, commit, Error.fromDatabase, message => new Error('Invalid', message));
}
export function confirm<P, T>(db: Connection, settled: Settlement<P, T>, explicit: boolean): T {return confirmWith(db, settled, explicit, message => new Error('Invalid', message));}
