// Preserve original safe SQL owner evidence and Native instance/request identity without stale request reuse.
import {traceError} from '../../service-error.mts';
import {DataError} from '../../../../data-interface/error.mts';
import {PluginDataError} from '../../../../data-interface/plugin-resources.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import {SafeDatabaseError} from '../../../native/safe-database-error.mts';
import type {NativeHost} from '../../../native/transport.mts';
import type {LiteratureTraceService} from '../../service.mts';
export function data(cause: unknown){if (!(cause instanceof PluginDataError)) throw cause; const error=traceError('storage_error',`${cause.message}：${cause.safeCause}`);error.dataError=cause;return error;}
export function owner(cause: unknown){if (!(cause instanceof DataError)) throw cause; const kind={Unavailable:'DATA_RUNTIME_UNAVAILABLE',Pair:'DATA_RUNTIME_PAIR_INVALID',Sql:'DATA_RUNTIME_STORAGE',Log:'DATA_RUNTIME_LOG',Admission:'DATA_RUNTIME_ADMISSION'}[cause.kind],error=traceError('storage_error',`重复项存储暂时不可用：${kind}`);if(cause.kind==='Sql')error.duplicateDatabaseError=SafeDatabaseError.sql('owner',cause.cause);return error;}
export function unknown(message:string,writes:boolean){const error=traceError('storage_error',message);if(writes)error.duplicateSql={state:'unknown'};return error;}
export function bind(host:NativeHost,error: unknown) {if (!(error instanceof NativeHostError)) throw error; const identity=host.requestIdentity();if(identity!==null){error.instanceId=identity[0];error.requestId=identity[1];}return error;}
export function scopeRequest(error:NativeHostError,before:readonly[string,string]|null){if(before!==null&&error.instanceId===before[0]&&error.requestId===before[1])error.requestId=null;return error;}
