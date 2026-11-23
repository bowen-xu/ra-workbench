// Closed effect metadata never includes provider content or raw database text.
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {TargetResult} from '@research-assistant/agent-core/text-patch/backend';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Error as StructuredResourceError} from '../../../structured-resources.mts';
import {BoundaryError} from '../../../hbs-storage/boundary.mts';
import * as patchJournal from '../patch-journal.mts';
import {object,jsonText,requireObject} from '../json.mts';
export function uncertain(record:SubmissionRecord,key:string,phase:string,error:unknown|null){let database:globalThis.Error|null=error instanceof StructuredResourceError&&error.kind==='Database'?error.databaseError:null;if(database===null&&error instanceof BoundaryError&&error.kind==='failure'){const cause=error.failure.failure.cause;if(cause.kind==='sourceDatabase')database=Object.assign(new globalThis.Error(cause.error.toString()),cause.error.sqliteExtendedCode===null?{}:{errno:cause.error.sqliteExtendedCode});}const detail=requireObject(database===null?patchJournal.unavailableReceipt(record,key,null):patchJournal.targetDiagnostic(record,key,phase,database));Object.assign(detail,{code:'TEXT_PATCH_EFFECT_UNCONFIRMED',phase,safeCause:'structured_effect_unconfirmed'});return detail;}
export function appendUnknown(results:TargetResult[],path:string,detail:JsonValue){results.push({path,name:null,status:'unknown',message:jsonText(detail),changeId:null,generation:null});}
export function lostReceipt(results:TargetResult[],detail:JsonValue){for(let index=0;index<results.length;index++)results[index]={...results[index]!,status:'unknown',message:jsonText(detail)};}
