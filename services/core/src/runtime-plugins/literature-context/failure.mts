// Original literature_context/failure.rs. Original source failures retain the same HBS boundary and SQL owner.
import {AiError} from '../../ai/error.mts';
import {Failure, FailureCause} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
export function original(error: AiError): BoundaryFailure<AiError> {return new BoundaryFailure(Failure.original(error), 'source-read', 'notStarted');}
export function sql(error: unknown, phase: string): BoundaryFailure<AiError> {const cause = FailureCause.SourceDatabase(SafeDatabaseError.sql(phase, error)); return new BoundaryFailure(new Failure(AiError.fromDatabase(error instanceof Error ? error : new Error(String(error))), cause), phase, 'notStarted');}
export function ai(error: AiError): BoundaryFailure<AiError> {return error.kind === 'Database' ? sql(error.databaseError, 'source-read') : original(error);}
export function data(error: PluginDataError): BoundaryFailure<AiError> {return new BoundaryFailure(new Failure(new AiError('TemporaryUnavailable'), FailureCause.SourceData(error)), 'source-read', 'notStarted');}
export function invalid(message: string): BoundaryFailure<AiError> {return original(new AiError('InvalidInput', message));}
export function changed(): BoundaryFailure<AiError> {return invalid('论文上下文计算所依据的数据已变化，请重试原请求。');}
