// Original core/hbs_storage/boundary.rs, Workbench c54f796: suspension only after confirmed settlement.
import type {EditableTemplateInputV1} from '@research-assistant/workbench-backend-sdk/editable-template';
import type {StructuredValidationInputV1} from '@research-assistant/workbench-backend-sdk/structured-validation';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {policySource, readingEvidenceSource, type StructuredPolicy, type StaticStructuredPolicy, type ReadingValidationEvidence, type ValidationSources} from '../ai/structured-resource-validation.mts';
import {Failure, Flow} from '../ai/structured-resource-validation/flow.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
export interface HbsSources<P, Policy extends StructuredPolicy<P> = StructuredPolicy<P>> {
  policyOnly(): Policy; require(): ValidationSources<P, Policy>;
  eagerValidationSources(): boolean; explicitSettlement(): boolean;
}
/** Original blanket HbsSources implementation for ValidationSources. */
export class ValidationHbsSources<P, Policy extends StructuredPolicy<P>> implements HbsSources<P, Policy> {
  constructor(readonly sources: ValidationSources<P, Policy>) {}
  policyOnly(): Policy {return this.sources.policy;}
  require(): ValidationSources<P, Policy> {return {policy: this.sources.policy, reading: this.sources.reading};}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
export class StaticHbsSources implements HbsSources<never, StaticStructuredPolicy> {
  readonly #policy: StaticStructuredPolicy | null; readonly #reading: ReadingValidationEvidence | null;
  constructor(readonly policy: GenerationPolicySource | null, readonly reading: PaperReadingSource | null) {this.#policy = policy === null ? null : policySource(policy); this.#reading = reading === null ? null : readingEvidenceSource(reading);}
  policyOnly(): StaticStructuredPolicy {if (this.#policy === null) throw Flow.original('CAPABILITY_UNAVAILABLE: literature_library.generation_policy_source'); return this.#policy;}
  require(): ValidationSources<never, StaticStructuredPolicy> {const policy = this.policyOnly(); if (this.#reading === null) throw Flow.original('CAPABILITY_UNAVAILABLE: literature_library.paper_reading_source'); return {policy, reading: this.#reading};}
  eagerValidationSources(): boolean {return true;} explicitSettlement(): boolean {return false;}
}
export type HbsNeed = {readonly kind: 'sources'} | {readonly kind: 'editableTemplate'; readonly slot: bigint; readonly input: EditableTemplateInputV1}
  | {readonly kind: 'structured'; readonly slot: bigint; readonly input: StructuredValidationInputV1}
  | {readonly kind: 'unreviewed'; readonly slot: bigint; readonly input: UnreviewedSelectionInputV1};
export type HbsOutcome = 'notStarted' | 'rolledBack' | 'committed' | 'unknown';
export const HbsOutcome = {NotStarted: 'notStarted', RolledBack: 'rolledBack', Committed: 'committed', Unknown: 'unknown'} as const;
export class BoundaryFailure<E = string> {
  constructor(readonly failure: Failure<E>, readonly phase: string, public outcome: HbsOutcome, readonly rollbackError: SafeDatabaseError | null = null) {}
  needsRecovery(): boolean {return this.outcome === 'unknown';}
}
const CONFIRMED_PAUSE = Symbol('HBS confirmed connection settlement');
export class ConfirmedPause<P> {
  private constructor(private readonly requested: P, private readonly settled: HbsOutcome) {}
  static [CONFIRMED_PAUSE]<P>(need: P, outcome: HbsOutcome): ConfirmedPause<P> {return new ConfirmedPause(need, outcome);}
  need(): P {return this.requested;} outcome(): HbsOutcome {return this.settled;}
}
export class BoundaryError<P, E = string> extends Error {
  private constructor(readonly kind: 'failure' | 'pause', readonly detail: BoundaryFailure<E> | ConfirmedPause<P>) {super(kind === 'failure' ? String((detail as BoundaryFailure<E>).failure.error) : 'HBS validation paused'); this.name = 'BoundaryError';}
  static failure<P, E>(value: BoundaryFailure<E>): BoundaryError<P, E> {return new BoundaryError('failure', value);}
  static pause<P, E = string>(value: ConfirmedPause<P>): BoundaryError<P, E> {return new BoundaryError('pause', value);}
  get failure(): BoundaryFailure<E> {if (this.kind !== 'failure') throw new Error('BoundaryError::Failure required'); return this.detail as BoundaryFailure<E>;}
  get pause(): ConfirmedPause<P> {if (this.kind !== 'pause') throw new Error('BoundaryError::Pause required'); return this.detail as ConfirmedPause<P>;}
  /** Preserve settlement evidence while narrowing the original Infallible error. */
  static isStatic<E>(value: unknown, accepts: (error: unknown) => error is E): value is BoundaryError<never, E> {
    return value instanceof BoundaryError && value.kind === 'failure' && value.failure instanceof BoundaryFailure
      && value.failure.failure instanceof Failure && accepts(value.failure.failure.error);
  }
  intoStatic(this: BoundaryError<never, E>): E {if (this.kind === 'pause') throw new Error('infallible validation cannot pause'); return this.failure.failure.error;}
}
export function failure<P, E>(cause: Failure<E>, phase: string, outcome: HbsOutcome): BoundaryError<P, E> {return BoundaryError.failure(new BoundaryFailure(cause, phase, outcome));}
function failurePhase<E>(value: Failure<E>, fallback: string): string {
  if (value.cause.kind === 'sourceDatabase') return ['sources', 'source-read', 'validation', 'begin', 'read', 'write', 'receipt', 'commit', 'postcommit-read', 'rollback', 'execution'].includes(value.cause.error.phase) ? value.cause.error.phase : fallback;
  return value.cause.kind === 'sourceData' || value.cause.kind === 'sourceReadUnavailable' ? 'source-read' : fallback;
}
/** Owned rusqlite Transaction lifetime; explicit ignores failed settlement cleanup, original static path retains Drop rollback. */
export class OwnedTransaction implements AsyncDisposable {
  #consumed = false; #ignoreDrop = false;
  private constructor(readonly connection: Connection) {}
  static async begin(connection: Connection): Promise<OwnedTransaction> {await connection.exec('BEGIN DEFERRED'); return new OwnedTransaction(connection);}
  /** Original Connection::unchecked_transaction: shared borrow, same non-nesting deferred SQL. */
  static beginUnchecked(connection: Connection): Promise<OwnedTransaction> {return OwnedTransaction.begin(connection);}
  /** Original transaction_with_behavior(Immediate) acquires the writer before resource reads. */
  static async beginImmediate(connection: Connection): Promise<OwnedTransaction> {await connection.exec('BEGIN IMMEDIATE'); return new OwnedTransaction(connection);}
  ignoreDrop(): void {this.#ignoreDrop = true;}
  async #finish(sql: string): Promise<void> {
    if (this.#consumed) throw new Error('transaction already consumed');
    this.#consumed = true;
    try {await this.connection.exec(sql);} finally {if (!this.#ignoreDrop && this.connection.inTransaction) {try {await this.connection.exec('ROLLBACK');} catch { /* Original Transaction Drop is best effort. */ }}}
  }
  commit(): Promise<void> {return this.#finish('COMMIT');} rollback(): Promise<void> {return this.#finish('ROLLBACK');}
  async [Symbol.asyncDispose](): Promise<void> {if (this.#consumed) return; this.#consumed = true; if (!this.#ignoreDrop) {try {await this.connection.exec('ROLLBACK');} catch { /* Original Drop suppresses rollback errors. */ }}}
}
export type Outcome<T, E> = {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: E};
type Settlement<P, T, E> = {readonly kind: 'complete'; readonly value: T} | {readonly kind: 'failure'; readonly value: BoundaryFailure<E>} | {readonly kind: 'pause'; readonly need: P};
function rollbackFailed<P, T, E>(cause: Failure<E>, phase: string, error: unknown): Settlement<P, T, E> {return {kind: 'failure', value: new BoundaryFailure(cause, phase, 'unknown', SafeDatabaseError.sql('rollback', error))};}
export async function settleWith<P, T, E>(tx: OwnedTransaction, result: Outcome<T, Flow<E, P>>, phase: string, explicit: boolean, commit: boolean,
  sql: (cause: unknown) => E, unsettled: (message: string) => E): Promise<Settlement<P, T, E>> {
  if (result.ok) {
    if (commit) {
      if (explicit) tx.ignoreDrop();
      try {await tx.commit(); return {kind: 'complete', value: result.value};}
      catch (cause) {return {kind: 'failure', value: new BoundaryFailure(Failure.sql(sql(cause), 'commit', cause), 'commit', 'unknown')};}
    }
    if (!explicit) {await tx[Symbol.asyncDispose](); return {kind: 'complete', value: result.value};}
    tx.ignoreDrop();
    try {await tx.rollback(); return {kind: 'complete', value: result.value};}
    catch (cause) {return rollbackFailed(Failure.original(unsettled('MODEL_STORAGE_ERROR：只读事务回滚未确认')), phase, cause);}
  }
  const error = result.error; if (error.kind === 'fail') phase = failurePhase(error.failure, phase);
  if (!explicit && error.kind === 'fail') {await tx[Symbol.asyncDispose](); return {kind: 'failure', value: new BoundaryFailure(error.failure, phase, 'unknown')};}
  tx.ignoreDrop(); let rollback: Outcome<void, unknown>;
  try {await tx.rollback(); rollback = {ok: true, value: undefined};} catch (cause) {rollback = {ok: false, error: cause};}
  if (rollback.ok) return error.kind === 'need' ? {kind: 'pause', need: error.need} : {kind: 'failure', value: new BoundaryFailure(error.failure, phase, 'rolledBack')};
  return rollbackFailed(error.kind === 'need' ? Failure.original(unsettled('MODEL_STORAGE_ERROR：验证准备回滚未确认')) : error.failure, phase, rollback.error);
}
export async function settle<P, T>(tx: OwnedTransaction, result: Outcome<T, Flow<string, P>>, phase: string, explicit: boolean, commit: boolean): Promise<Settlement<P, T, string>> {return settleWith(tx, result, phase, explicit, commit, message, value => value);}
export function confirmWith<P, T, E>(db: Connection, settled: Settlement<P, T, E>, explicit: boolean, unsettled: (message: string) => E): T {
  const autocommit = !db.inTransaction;
  if (settled.kind === 'pause') {if (autocommit) throw BoundaryError.pause(ConfirmedPause[CONFIRMED_PAUSE](settled.need, 'rolledBack')); throw failure(Failure.original(unsettled('MODEL_STORAGE_ERROR：验证准备回滚未确认')), 'rollback', 'unknown');}
  if (settled.kind === 'complete') {if (!explicit || autocommit) return settled.value; throw failure(Failure.original(unsettled('MODEL_STORAGE_ERROR：事务结算未确认')), 'commit', 'unknown');}
  if (explicit && !autocommit) settled.value.outcome = 'unknown'; throw BoundaryError.failure(settled.value);
}
export function confirm<P, T>(db: Connection, settled: Settlement<P, T, string>, explicit: boolean): T {return confirmWith(db, settled, explicit, value => value);}
export function readResult<P, T>(db: Connection, result: Outcome<T, Flow<string, P>>, phase: string): T {
  if (result.ok) return result.value; const error = result.error;
  if (error.kind === 'fail') throw failure(error.failure, failurePhase(error.failure, phase), 'notStarted');
  if (!db.inTransaction) throw BoundaryError.pause(ConfirmedPause[CONFIRMED_PAUSE](error.need, 'notStarted'));
  throw failure(Failure.original('MODEL_STORAGE_ERROR：只读验证仍持有事务'), 'execution', 'unknown');
}
export function message(error: unknown): string {return error instanceof Error ? error.message : String(error);}
