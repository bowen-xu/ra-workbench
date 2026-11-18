// Original review/boundary.rs. Typed resource failures adapt to the unique HBS settlement/confirmation algorithm.
import type {Connection} from '../../storage/connection.mts';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import type {GenerationPolicySource} from '../../ai/generation-policy.mts';
import {Failure, FailureCause, Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {StructuredPolicy} from '../../ai/structured-resource-validation.mts';
import {BoundaryError, BoundaryFailure, settleWith, confirmWith, type OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import {Error} from '../index.mts';
import type {Resource, ReviewDraft} from '../model.mts';
export interface ReviewPolicy<P> extends StructuredPolicy<P> {selectUnreviewed(input: UnreviewedSelectionInputV1): readonly string[];}
/** Original ReviewPolicy implementation for the static GenerationPolicySource. */
export function staticUnreviewed(policy: GenerationPolicySource, input: UnreviewedSelectionInputV1): readonly string[] {return policy.unreviewedFields(input.pendingFieldIds, input.protectedFieldIds, input.reviewedFieldIds);}
export class ReviewRoute {
  static readonly Static = new ReviewRoute(false); static readonly Native = new ReviewRoute(true);
  private constructor(private readonly native: boolean) {} explicit(): boolean {return this.native;}
  review(resource: Resource, input: ReviewDraft): void {if (this.native && (!['portrait', 'structuredReading'].includes(resource.kind) || input.action !== 'keep' || input.scope !== 'unreviewed' || input.fieldIds !== null)) throw new Error('Invalid', '原生审阅仅支持画像或结构化阅读的 Keep 未校验');}
  history(resource: Resource): void {if (this.native && !['portrait', 'structuredReading'].includes(resource.kind)) throw new Error('Invalid', '原生历史回放仅支持画像或结构化阅读');}
}
function projectFailure(cause: unknown, phase: string): Failure<Error> {const error = cause instanceof Error ? cause : Error.fromDatabase(cause); return new Failure(error, error.kind === 'Database' ? FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error.databaseError)) : FailureCause.Original);}
export function beforeTransaction<P>(cause: unknown, phase: string): BoundaryError<P, Error> {return BoundaryError.failure(new BoundaryFailure(projectFailure(cause, phase), phase, 'notStarted'));}
export function flow<P>(cause: unknown): Flow<Error, P> {if (cause instanceof Flow) return cause; return Flow.original(cause instanceof Error ? cause : Error.fromDatabase(cause));}
type Settlement<P, T> = Parameters<typeof confirmWith<P, T, Error>>[1];
export async function settle<P, T>(tx: OwnedTransaction, result: Outcome<readonly [T, boolean], Flow<Error, P>>, phase: string, explicit: boolean): Promise<Settlement<P, T>> {
  let adapted: Outcome<T, Flow<Error, P>>, commit = false;
  if (result.ok) {adapted = {ok: true, value: result.value[0]}; commit = result.value[1];}
  else {let error = result.error; if (error.kind === 'fail' && error.failure.cause.kind === 'original' && error.failure.error.kind === 'Database') error = Flow.fail(new Failure(error.failure.error, FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error.failure.error.databaseError)))); adapted = {ok: false, error};}
  return settleWith(tx, adapted, phase, explicit, commit, Error.fromDatabase, message => new Error('Invalid', message));
}
export function confirm<P, T>(db: Connection, settled: Settlement<P, T>, explicit: boolean): T {return confirmWith(db, settled, explicit, message => new Error('Invalid', message));}
