import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MergeFailureSerde} from '../../../literature-duplicate-merge/outcome.mts';
import {traceError} from '../../service-error.mts';
import {DataError} from '../../../../data-interface/error.mts';
import {MergeProblem,MergeFailure,type MergePhase,type MergeOutcome} from '../../../literature-duplicate-merge/index.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {LiteratureTraceService} from '../../service.mts';
export function failure(cause:unknown){if(!(cause instanceof MergeFailure))throw cause;const error=traceError(cause.outcome==='unknown'?'storage_error':cause.problem.code(),cause.message);error.operationId=cause.operationId;attachFailure(error,cause);return error;}
export function problem(cause:unknown,outcome:MergeOutcome){if(!(cause instanceof MergeProblem))throw cause;return failure(new MergeFailure(cause,outcome));}
export function owner(phase:MergePhase,cause: unknown){if (!(cause instanceof DataError)) throw cause; const kind={Unavailable:'DATA_RUNTIME_UNAVAILABLE',Pair:'DATA_RUNTIME_PAIR_INVALID',Sql:'DATA_RUNTIME_STORAGE',Log:'DATA_RUNTIME_LOG',Admission:'DATA_RUNTIME_ADMISSION'}[cause.kind];return problem(new MergeProblem(phase,cause.kind==='Sql'?{kind:'database',diagnostic:SafeDatabaseError.sql('owner',cause.cause)}:{kind:'owner',diagnostic:kind}),'notStarted');}
export function unknown(message:string){const error=problem(new MergeProblem('unknown',{kind:'owner',diagnostic:'MERGE_WORKER_UNSETTLED'}),'unknown');error.message=message;return error;}
export function captureFailed(){return problem(new MergeProblem('header',{kind:'owner',diagnostic:'MERGE_CAPTURE_WORKER_FAILED'}),'notStarted');}
export function setNotStarted(error:NativeHostError){attachFailure(error,new MergeFailure(new MergeProblem('preparation',{kind:'owner',diagnostic:'MERGE_NOT_DISPATCHED'}),'notStarted'));}
export function bind(host:NativeHost,error: unknown) {if (!(error instanceof NativeHostError)) throw error; const identity=host.requestIdentity();if(identity!==null){error.instanceId=identity[0];error.requestId=identity[1];}return error;}
export function scopeRequest(error:NativeHostError,before:readonly[string,string]|null){if(before!==null&&error.instanceId===before[0]&&error.requestId===before[1])error.requestId=null;return error;}

/** Keep the original failure owned by the serializer closure; expose the validated public DTO. */
function attachFailure(error:NativeHostError,cause:MergeFailure):void{const value=MergeFailureSerde.decode(encodeJsonValue(cause.toJSON()));Object.defineProperty(value,'toJSON',{value:()=>cause.toJSON()});error.duplicateMerge=value;}
