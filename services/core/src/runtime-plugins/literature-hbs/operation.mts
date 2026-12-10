// Original literature_hbs/operation.rs. Retained for Agent text-tools structured write error projection.
import {BoundaryError, BoundaryFailure, type HbsNeed} from '../../hbs-storage/boundary.mts';
import {Failure} from '../../ai/structured-resource-validation/flow.mts';
import type {WriteDraft, WriteResult, Error as ResourceError} from '../../structured-resources.mts';
import {HbsOperationError} from './failure.mts';
import type {ResourceOperationError} from './operation.wire.mts';
export type {ResourceOperationError} from './operation.wire.mts';
export {ResourceOperationErrorSerde} from './operation.wire.mts';
export type StructuredOperation = {kind: 'textWrite'; input: WriteDraft};
export type StructuredOutput = {kind: 'write'; result: WriteResult};
export type OperationFailure = {kind: 'hbs'; error: string} | {kind: 'resource'; error: ResourceError};
export class OperationError extends Error {
  constructor(readonly value: {kind: 'existing'; error: HbsOperationError} | {kind: 'resource'; error: BoundaryFailure<ResourceError>}) {super(value.kind === 'existing' ? value.error.message : String(value.error.failure.error)); this.name = 'OperationError';}
  static existing(error: HbsOperationError): OperationError {return new OperationError({kind: 'existing', error});}
  static resource(error: BoundaryFailure<ResourceError>): OperationError {return new OperationError({kind: 'resource', error});}
  static unknown(): OperationError {return this.existing(HbsOperationError.unknown());}
  intoWrite(request: string): ResourceOperationError {const error = this.intoResource(request); return error.nativeFailure !== null || error.code === 'storage_error' ? {...error, message: error.message + '；请重试原保存请求，核对已提交草稿和正式发布结果。'} : error;}
  intoResource(request: string): ResourceOperationError {
    if (this.value.kind === 'existing') {const [message, nativeFailure] = this.value.error.intoWire(); return {code: 'storage_error', message, requestId: request, nativeFailure};}
    const original = this.value.error, code = original.failure.error.commandCode(), mapped = mapFailure(original, value => resourceMessage(value, original.phase));
    const unsettled = mapped.outcome === 'unknown' || mapped.outcome === 'committed', [message, nativeFailure] = HbsOperationError.boundary(mapped).intoWire();
    const technical = unsettled || (nativeFailure !== null && nativeFailure.kind !== 'pureRejected');
    return {code: technical ? 'storage_error' : code, message, requestId: request, nativeFailure};
  }
}
export function operationError(error: BoundaryFailure<OperationFailure>): OperationError {
  const original = error.failure.error, mapped = new BoundaryFailure(new Failure(original.error, error.failure.cause), error.phase, error.outcome, error.rollbackError);
  return original.kind === 'hbs' ? OperationError.existing(HbsOperationError.boundary(mapped as BoundaryFailure<string>)) : OperationError.resource(mapped as BoundaryFailure<ResourceError>);
}
export function mapBoundary<E>(error: BoundaryError<HbsNeed, E>, project: (value: E) => OperationFailure): BoundaryError<HbsNeed, OperationFailure> {return error.kind === 'pause' ? BoundaryError.pause(error.pause) : BoundaryError.failure(mapFailure(error.failure, project));}
function mapFailure<E, F>(failure: BoundaryFailure<E>, project: (value: E) => F): BoundaryFailure<F> {return new BoundaryFailure(failure.failure.mapError(project), failure.phase, failure.outcome, failure.rollbackError);}
function resourceMessage(error: ResourceError, phase: string): string {
  const message = error.message, code = error.commandCode();
  if (phase === 'postcommit-read' && ((code === 'not_found' && message === '找不到结构化资源') || (code === 'storage_error' && message === '结构化资源存储不可用') || (code === 'invalid_input' && message === '结构化资源存储格式无效'))) return `MODEL_STORAGE_ERROR：${code}：${message}`;
  return message;
}
