// Original reading_child_tool.rs:282 and note_child_tool.rs:222, both cfg(test) in mod.rs.
// Archived error-output and paper preparation diagnostic helpers remain test-only.
import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RunError,ToolOutcomeDiagnostic,InvalidToolOutcomeDiagnostic,type ToolOutput} from '@research-assistant/agent-core/runner';
import {childSubmissionRequestId} from '@research-assistant/agent-core/conversation';
import {StorageFailure,SourceFailure,type Error as SubmissionError} from '../../../../src/agent/reading-submission.mts';
import type {ChildPreparationReason} from '../../../../src/agent/reading-child-commands.mts';
import type {Error as ReadingError} from '../../../../src/agent/reading-child-commands.mts';
import type {Error as NoteError} from '../../../../src/agent/note-child-commands.mts';
export function errorOutput(error:ReadingError|NoteError):ToolOutput {
  try{return {content:Buffer.from(encodeJsonValue(error.toJSON())).toString('utf8'),is_error:true};}
  catch{throw new RunError('ToolUnavailable');}
}

// Original reading_child_tool.rs preparation_error, a whole cfg(test) module.
function diagnostic(value:JsonValue):RunError {
  try{return new RunError('ToolOutcomeUnknownDiagnostic',ToolOutcomeDiagnostic.tryFromValue(value));}
  catch(cause){if(cause instanceof InvalidToolOutcomeDiagnostic)return new RunError('ToolOutcomeUnknown');throw cause;}
}
export function preparationError(actualChild:string,request:string,reason:ChildPreparationReason,expectedChild:string,parentScope:readonly[string,string,string]):RunError {
  const unknown=()=>new RunError('ToolOutcomeUnknown');
  if(actualChild!==expectedChild||request!==childSubmissionRequestId(expectedChild))return unknown();
  const [conversationId,turnId,contextSnapshotId]=parentScope;
  const identity={conversationId,turnId,contextSnapshotId,resultId:actualChild,requestId:request};
  if(reason.type==='preparation'&&reason.reason.kind==='OutcomeUnknown'){
    const detail=reason.reason.detail;
    if(detail===null||detail instanceof StorageFailure||detail instanceof SourceFailure||detail.conversationId!==expectedChild||detail.requestId!==request)return unknown();
    return diagnostic({code:'DATA_OPERATION_OUTCOME_UNKNOWN',phase:detail.phase,safeCause:detail.safeCause,...identity,sqliteCode:detail.sqliteCode,sqliteExtendedCode:detail.sqliteExtendedCode===null?null:BigInt(detail.sqliteExtendedCode)});
  }
  if(reason.type==='preparation'&&reason.reason.kind==='Storage'){
    const detail=reason.reason.detail;
    if(!(detail instanceof StorageFailure)||detail.operationId!==request)return unknown();
    return diagnostic({code:detail.code,phase:detail.phase,safeCause:detail.safeCause,...identity,journalRequestId:request,sqliteCode:detail.sqliteCode,sqliteExtendedCode:detail.sqliteExtendedCode===null?null:BigInt(detail.sqliteExtendedCode)});
  }
  let safeCause:string;
  if(reason.type==='creationReplayed')safeCause='paper_child_creation_replayed';
  else{
    const causes={InvalidInput:'paper_preparation_invalid_input',Unbound:'paper_preparation_unbound',Conflict:'paper_preparation_conflict',ModelUnavailable:'paper_preparation_model_unavailable',Budget:'paper_preparation_budget',Unavailable:'paper_preparation_unavailable'} as const;
    const kind:SubmissionError['kind']=reason.reason.kind;
    if(kind==='Source'||kind==='Storage'||kind==='OutcomeUnknown')return unknown();
    safeCause=causes[kind];
  }
  return diagnostic({code:'CHILD_SUBMISSION_UNCONFIRMED',phase:'paper-child-preparation',safeCause,...identity});
}
