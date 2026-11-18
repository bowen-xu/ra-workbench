// Original safe source provenance augments the existing code/reason classification.
import type {FailureCause} from '../../ai/structured-resource-validation/flow.mts';
import type {WritingContextError} from '../writing-context.mts';
import type {WritingNativeError} from '../writing-submission.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
export type WritingSourceDiagnostic={kind:'native';packageKey:string;instanceId:string;requestId:string;rejection:WritingContextError|null}|{kind:'nativeFailure';error:WritingNativeError}|{kind:'data';error:PluginDataError}|{kind:'database';error:SafeDatabaseError}|{kind:'unavailable'};
export function sourceDiagnostic(cause:FailureCause,rejection:WritingContextError|null):WritingSourceDiagnostic|null{switch(cause.kind){case'nativeRejection':return{kind:'native',packageKey:cause.origin.packageKey,instanceId:cause.origin.instanceId,requestId:cause.origin.nativeRequestId,rejection};case'sourceData':return{kind:'data',error:cause.error};case'sourceDatabase':return{kind:'database',error:cause.error};case'sourceReadUnavailable':return{kind:'unavailable'};case'original':return null;}}
export interface WritingPreparationDiagnostic{conversationId:string;manuscriptId:string;operationId:string;inputId:string;source:WritingSourceDiagnostic}
// Concrete error DTOs supply their existing public Serde; generic Error fields are never stringified as an empty object.
export class WritingFailure<E>{readonly writingSource:WritingPreparationDiagnostic;constructor(readonly error:E,source:WritingSourceDiagnostic,conversationId:string,manuscriptId:string,operationId:string,inputId:string){this.writingSource={conversationId,manuscriptId,operationId,inputId,source};}toValue(errorSerde:Serde<E>,sourceSerde:Serde<WritingPreparationDiagnostic>):JsonValue{const value=decodeJsonValue(errorSerde.encode(this.error));if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('queued preparation errors are objects');return{...value,writingSource:decodeJsonValue(sourceSerde.encode(this.writingSource))};}}
