import {traceError} from '../../service-error.mts';
import {DataError} from '../../../../data-interface/error.mts';
import {UndoProblem,UndoFailure,type UndoOutcome} from '../../../literature-duplicate-undo/index.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {LiteratureTraceService} from '../../service.mts';
export function failure(cause:UndoFailure){const error=traceError(cause.outcome==='unknown'?'storage_error':cause.problem.code(),cause.message);error.duplicateUndo=cause;return error;}
export function problem(cause:UndoProblem,outcome:UndoOutcome){return failure(new UndoFailure(cause,outcome));}
export function owner(cause: unknown){if (!(cause instanceof DataError)) throw cause; const kind={Unavailable:'DATA_RUNTIME_UNAVAILABLE',Pair:'DATA_RUNTIME_PAIR_INVALID',Sql:'DATA_RUNTIME_STORAGE',Log:'DATA_RUNTIME_LOG',Admission:'DATA_RUNTIME_ADMISSION'}[cause.kind];return problem(new UndoProblem('header',cause.kind==='Sql'?{kind:'database',diagnostic:SafeDatabaseError.sql('owner',cause.cause)}:{kind:'owner',diagnostic:kind}),'notStarted');}
export function unknown(message:string){const error=problem(new UndoProblem('unknown',{kind:'owner',diagnostic:'UNDO_WORKER_UNSETTLED'}),'unknown');error.message=message;return error;}
export function setNotStarted(error:NativeHostError){error.duplicateUndo=new UndoFailure(new UndoProblem('preparation',{kind:'owner',diagnostic:'UNDO_NOT_DISPATCHED'}),'notStarted');}
export function bind(host:NativeHost,error: unknown) {if (!(error instanceof NativeHostError)) throw error; const identity=host.requestIdentity();if(identity!==null){error.instanceId=identity[0];error.requestId=identity[1];}return error;}
export function scopeRequest(error:NativeHostError,before:readonly[string,string]|null){if(before!==null&&error.instanceId===before[0]&&error.requestId===before[1])error.requestId=null;return error;}
