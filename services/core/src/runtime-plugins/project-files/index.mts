// Original core/runtime_plugins/project_files/mod.rs diagnostic helpers.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {NativeHostError,NativeProfile,SafeDatabaseError} from '../native/index.mts';
export function failure(code:string,message:string,key:string):NativeHostError{return NativeHostError.forProfile(NativeProfile.ProjectFiles,code,message).package(key);}
export function dataFailure(cause:PluginDataError):NativeHostError{const error=failure(cause.originalSqlFailure?'storage_error':cause.code,`${cause.message}：${cause.safeCause}`,cause.packageKey);error.dataError=cause;return error;}
export function decidedFailure(code:string,message:string,key:string,instanceId:string,requestId:string):NativeHostError{const error=failure(code,message,key);error.instanceId=instanceId;error.requestId=requestId;return error;}
export function sqlError(key:string,phase:string,cause:unknown):NativeHostError{const diagnostic=SafeDatabaseError.sql(phase,cause),error=failure('storage_error',String(diagnostic),key);error.saveDatabaseError=diagnostic;return error;}
