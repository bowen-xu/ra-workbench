// Recheck current host binding and immutable manuscript scope inside steering admission/recovery.
import {checkBinding,validateScope,WritingSubmissionError,type WritingSubmissionService} from '../writing-submission.mts';
import {SqliteSteeringStore} from '../repository/steering.mts';
import * as skillsSteering from '../skills/steering.mts';
import {SteeringError,type SteeringInput,type SteeringScope} from '@research-assistant/agent-core/steering';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {read} from '../repository/submissions.mts';
import {WRITING_SUBMISSION_SQL as SQL} from './original-sql.mts';
const uuid=defineSerde<string>({kind:'uuid'});
export function steer(self:WritingSubmissionService,manuscript:string,input:SteeringInput){return new SqliteSteeringStore(self.store.sharedAgentConnection()).enqueueWithResources(input,db=>checkScope(db,manuscript,input.scope),(db,input)=>skillsSteering.prepare(db,self.store,input));}
export function recoverSteering(self:WritingSubmissionService,manuscript:string,scope:SteeringScope){return new SqliteSteeringStore(self.store.sharedAgentConnection()).recoverableChecked(scope,db=>checkScope(db,manuscript,scope));}
export async function checkScope(db:Connection,manuscript:string,scope:SteeringScope){try{await checkBinding(db,scope.conversation_id,manuscript);}catch(cause){throw new SteeringError(cause instanceof WritingSubmissionError&&cause.kind==='Unbound'?'Closed':'Unavailable');}let row;try{row=await db.get(SQL['steering.rs:check_scope'][0],[scope.conversation_id,scope.turn_id]);}catch{throw new SteeringError('Unavailable');}if(!row)throw new SteeringError('Closed');let request:string;try{request=uuid.decode(encodeJsonValue(String(row.request_id)));}catch{throw new SteeringError('Invalid');}let record;try{record=await read(db,scope.conversation_id,request);}catch{throw new SteeringError('Unavailable');}if(record===null)throw new SteeringError('Closed');try{validateScope(record,manuscript);}catch{throw new SteeringError('Closed');}}
