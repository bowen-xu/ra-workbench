// Original core/ai/structured_resource_validation/flow.rs, Workbench c54f796.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import {AiError} from '../error.mts';
import type {KnowledgeError} from '../knowledge-contracts.mts';
export interface DecisionOrigin {readonly packageKey: string; readonly instanceId: string; readonly nativeRequestId: string}
export type FailureCause = {readonly kind: 'original' | 'sourceReadUnavailable'}
  | {readonly kind: 'nativeRejection'; readonly origin: DecisionOrigin}
  | {readonly kind: 'sourceData'; readonly error: PluginDataError}
  | {readonly kind: 'sourceDatabase'; readonly error: SafeDatabaseError};
export const FailureCause = {
  Original: {kind: 'original'} as const, SourceReadUnavailable: {kind: 'sourceReadUnavailable'} as const,
  NativeRejection: (origin: DecisionOrigin): FailureCause => ({kind: 'nativeRejection', origin}),
  SourceData: (error: PluginDataError): FailureCause => ({kind: 'sourceData', error}),
  SourceDatabase: (error: SafeDatabaseError): FailureCause => ({kind: 'sourceDatabase', error}),
};
export class Failure<E> {
  constructor(readonly error: E, readonly cause: FailureCause) {}
  static original<E>(error: E): Failure<E> {return new Failure(error, FailureCause.Original);}
  static sql<E>(error: E, phase: string, cause: unknown): Failure<E> {return new Failure(error, FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, cause)));}
  mapError<F>(map: (error: E) => F): Failure<F> {return new Failure(map(this.error), this.cause);}
}
type FlowValue<E, P> = {readonly kind: 'fail'; readonly failure: Failure<E>} | {readonly kind: 'need'; readonly need: P};
export class Flow<E, P = never> extends Error {
  private constructor(readonly value: FlowValue<E, P>) {super(value.kind === 'fail' ? String(value.failure.error) : 'validation suspended'); this.name = 'Flow';}
  get kind(): FlowValue<E, P>['kind'] {return this.value.kind;}
  get failure(): Failure<E> {if (this.value.kind !== 'fail') throw new Error('Flow::Fail required'); return this.value.failure;}
  get need(): P {if (this.value.kind !== 'need') throw new Error('Flow::Need required'); return this.value.need;}
  static fail<E, P = never>(failure: Failure<E> | {readonly error: E; readonly cause: FailureCause}): Flow<E, P> {return new Flow({kind: 'fail', failure: failure instanceof Failure ? failure : new Failure(failure.error, failure.cause)});}
  static need<E = never, P = never>(need: P): Flow<E, P> {return new Flow({kind: 'need', need});}
  static original<E, P = never>(error: E): Flow<E, P> {return Flow.fail(Failure.original(error));}
  mapError<F>(map: (error: E) => F): Flow<F, P> {return this.value.kind === 'fail' ? Flow.fail(this.value.failure.mapError(map)) : Flow.need(this.value.need);}
  /** Reify the original Infallible branch after JavaScript erased its generics. */
  static isStatic<E>(value: unknown, accepts: (error: unknown) => error is E): value is Flow<E, never> {
    return value instanceof Flow && value.value !== null && typeof value.value === 'object'
      && value.value.kind === 'fail' && value.value.failure instanceof Failure && accepts(value.value.failure.error);
  }
  intoStatic(this: Flow<E, never>): E {if (this.value.kind === 'need') throw new Error('infallible validation cannot pause'); return this.value.failure.error;}
  static fromAiError<P = never>(error: AiError): Flow<AiError, P> {
    const sql = error.kind === 'Database' ? error.databaseError : error.kind === 'Knowledge' && error.knowledgeError?.kind === 'Database' ? error.knowledgeError.databaseError : undefined;
    return Flow.fail(new Failure(error, sql === undefined ? FailureCause.Original : FailureCause.SourceDatabase(SafeDatabaseError.sql('execution', sql))));
  }
  static fromSql<P = never>(error: Error): Flow<AiError, P> {return Flow.fromAiError(AiError.fromDatabase(error));}
  static fromKnowledge<P = never>(error: KnowledgeError): Flow<AiError, P> {return Flow.fromAiError(AiError.fromKnowledge(error));}
}
