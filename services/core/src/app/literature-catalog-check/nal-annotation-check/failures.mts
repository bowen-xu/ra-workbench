import {observeSql} from '../../../storage/sql-authorizer.mts';
// Original nal_annotation_check/failures.rs: real SQL authorizer/trigger observations.
import type {AppStore} from '../../../storage/index.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import type {NalAnnotationRequest} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {NativeHostError,NativeHostErrorSerde} from '../../../runtime-plugins/native/diagnostics.mts';
import {TARGET,request} from '../nal-annotation-check.mts';
import * as readback from '../nal-bootstrap-check/readback.mts';
export async function call(store:AppStore,service:LiteratureTraceService,key:string,input:NalAnnotationRequest,code:string,message:string,status:string):Promise<JsonValue>{
  let failure:NativeHostError;
  try{await service.ensureNalAnnotation(store.sharedAgentConnection(),key,input);throw new Error('synthetic annotation failure unexpectedly succeeded');}catch(error){if(!(error instanceof NativeHostError))throw error;failure=error;}
  const value=decodeJsonValue(NativeHostErrorSerde.encode(failure)) as Record<string,JsonValue>;
  if(failure.code!==code||failure.message!==message||(value.annotationOutcome as Record<string,JsonValue>)?.status!==status||failure.packageKey!==key||(status==='rolledBack'&&(failure.instanceId==null||failure.requestId==null)))throw new Error(`annotation failure lost its original error/settlement/identity: ${String(failure)}`);
  return value;
}
export async function invalidBeforeSql(store:AppStore,service:LiteratureTraceService,key:string):Promise<JsonValue>{
  const visits=new BigUint64Array(new SharedArrayBuffer(8)),db=await store.connection();
  try{await observeSql(db.raw,[{count:{buffer:visits.buffer,index:0}}]);}finally{await db.close();}
  let result:JsonValue|undefined,caught:unknown;
  try{result=await call(store,service,key,request(' \t','Synthetic invalid target'),'invalid_input','笔记目标或标题无效','notStarted');}catch(error){caught=error;}
  // Capture before teardown: connection materialization itself may execute SQL.
  const observedSqlActions=Atomics.load(visits,0),clear=await store.connection();
  try{await observeSql(clear.raw,null);}finally{await clear.close();}
  if(caught!==undefined)throw caught;
  if(observedSqlActions!==0n)throw new Error('invalid annotation request reached Core SQL before validation');
  (result as Record<string,JsonValue>).observedSqlActions=0n;return result!;
}
export async function observeNotes(store:AppStore):Promise<BigUint64Array>{
  const attempts=new BigUint64Array(new SharedArrayBuffer(8)),db=await store.connection();
  try{db.raw.function('observe_annotation_cli_note',{directOnly:false},()=>{Atomics.add(attempts,0,1n);return 0n;});
    await db.raw.exec('create temp trigger observe_annotation_cli_note_insert after insert on note_pages\n         begin select observe_annotation_cli_note(); end;');return attempts;
  }finally{await db.close();}
}
export async function writeFailure(store:AppStore,service:LiteratureTraceService,key:string,link:boolean,queue:BigUint64Array,notes:BigUint64Array):Promise<JsonValue>{
  const before=await readback.snapshot(store),queueBefore=Atomics.load(queue,0),notesBefore=Atomics.load(notes,0);
  const[trigger,sql]=link?['fail_annotation_cli_link',"create temp trigger fail_annotation_cli_link before insert on nal_annotations\n             when new.concept_id='bootstrap-endpoint'\n             begin select raise(abort,'synthetic annotation CLI link failure'); end;"]:['fail_annotation_cli_revision',"create temp trigger fail_annotation_cli_revision before update of revision on nal_state\n             when exists(select 1 from nal_annotations where concept_id='bootstrap-endpoint')\n             begin select raise(abort,'synthetic annotation CLI final revision failure'); end;"];
  const db=await store.connection();try{await db.raw.exec(sql);}finally{await db.close();}
  let failure:JsonValue;
  try{failure=await call(store,service,key,request(TARGET,'Synthetic rolled-back Core annotation note'),'storage_error','关系存储失败，请重试','rolledBack');}
  finally{const clear=await store.connection();try{await clear.raw.exec(`drop trigger ${trigger}`);}finally{await clear.close();}}
  const queueAttempts=Atomics.load(queue,0)-queueBefore,noteAttempts=Atomics.load(notes,0)-notesBefore;
  if(queueAttempts===0n||noteAttempts!==1n||!rustEqual(await readback.snapshot(store),before))throw new Error(`annotation SQL failure did not roll back startup/queue and exactly one attempted Core page: queue=${queueAttempts}, notes=${noteAttempts}`);
  return{failure,startupQueueInsertAttempts:queueAttempts,coreNoteInsertAttempts:noteAttempts,sameCompleteSqlSnapshot:true};
}
