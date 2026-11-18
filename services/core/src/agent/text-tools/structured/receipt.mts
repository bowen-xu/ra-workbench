// Closed effect metadata never includes provider content or raw database text.
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {TargetResult} from '@research-assistant/agent-core/text-patch/backend';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Error as StructuredResourceError} from '../../../structured-resources.mts';
import * as patchJournal from '../patch-journal.mts';
import {object,jsonText,requireObject} from '../json.mts';
export function uncertain(record:SubmissionRecord,key:string,phase:string,error:unknown|null){const detail=requireObject(error instanceof StructuredResourceError&&error.kind==='Database'?patchJournal.targetDiagnostic(record,key,phase,error.databaseError):patchJournal.unavailableReceipt(record,key,null));Object.assign(detail,{code:'TEXT_PATCH_EFFECT_UNCONFIRMED',phase,safeCause:'structured_effect_unconfirmed'});return detail;}
export function appendUnknown(results:TargetResult[],path:string,detail:JsonValue){results.push({path,name:null,status:'unknown',message:jsonText(detail),changeId:null,generation:null});}
export function lostReceipt(results:TargetResult[],detail:JsonValue){for(let index=0;index<results.length;index++)results[index]={...results[index]!,status:'unknown',message:jsonText(detail)};}
