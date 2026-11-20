import type {BindValue} from '@appthreat/sqlite3';
// Original nal_mutation_check/failures.rs: startup/CAS order and actual SQL faults.
import type {AppStore} from '../../../storage/index.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import type {NalMutation} from '@research-assistant/workbench-backend-sdk/nal-mutation';
import type {NalState} from '@research-assistant/workbench-backend-sdk/nal-state';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {NativeHostError,NativeHostErrorSerde} from '../../../runtime-plugins/native/diagnostics.mts';
import {read,statement,term,paper} from '../nal-mutation-check.mts';
import * as fixture from '../nal-bootstrap-check/fixture.mts';
import * as readback from '../nal-bootstrap-check/readback.mts';
export interface Startup{note:string;document:JsonValue;queue:BigUint64Array;state:NalState;metadata:JsonValue;failures:JsonValue[];}
interface Expected{code:string;message:string;phase:string;}
async function rejected(store:AppStore,service:LiteratureTraceService,key:string,mutation:NalMutation,revision:bigint,expected:Expected):Promise<JsonValue>{
  const before=await readback.snapshot(store);let error:NativeHostError;
  try{await service.mutateNalNetwork(store.sharedAgentConnection(),key,mutation,revision);throw new Error('synthetic mutation failure unexpectedly succeeded');}catch(cause){if(!(cause instanceof NativeHostError))throw cause;error=cause;}
  const value=decodeJsonValue(NativeHostErrorSerde.encode(error)) as Record<string,JsonValue>;
  if(error.code!==expected.code||error.message!==expected.message||(value.mutationOutcome as Record<string,JsonValue>)?.status!=='rolledBack'||(value.mutationProblem as Record<string,JsonValue>)?.phase!==expected.phase||error.packageKey!==key||error.instanceId==null||error.requestId==null||Object.hasOwn(value,'mutationRollbackError')||!rustEqual(await readback.snapshot(store),before))throw new Error(`mutation failure lost exact settlement, safe cause, identity or rollback: ${String(error)}`);
  return value;
}
async function exec(store:AppStore,sql:string,params:readonly BindValue[]=[]):Promise<bigint|number|void>{const db=await store.connection();try{if(params.length)return(await db.raw.run(sql,[...params])).changes;await db.raw.exec(sql);}finally{await db.close();}}
export async function startup(store:AppStore,service:LiteratureTraceService,key:string):Promise<Startup>{
  const[note,queue]=await fixture.seed(store),document=await fixture.note(store,note),empty=():NalMutation=>({kind:'add_statements',statements:[]});
  const malformed=await rejected(store,service,key,empty(),-9223372036854775808n,{code:'invalid_input',message:'关系数据结构无效',phase:'startup'}),malformedAttempts=Atomics.load(queue,0);
  if(malformedAttempts!==8n||!rustEqual(await fixture.note(store,note),document))throw new Error(`original malformed startup did not roll back eight queue attempts and preserve the Core note: ${malformedAttempts}`);
  const changed=await exec(store,'delete from nal_statements where id=?1',[fixture.BAD]);if(changed!==1&&changed!==1n)throw new Error('synthetic malformed Fact repair did not affect one row');
  const conflict=await rejected(store,service,key,empty(),-9223372036854775808n,{code:'version_conflict',message:'关系已变化，请刷新后重试',phase:'revisionCheck'}),conflictAttempts=Atomics.load(queue,0)-malformedAttempts;
  if(conflictAttempts!==8n||!rustEqual(await fixture.note(store,note),document))throw new Error('CAS did not follow complete startup and precede empty-batch validation');
  const before=Atomics.load(queue,0),state=await read(store,service,key),committedAttempts=Atomics.load(queue,0)-before,metadata=await readback.metadata(store);
  if(committedAttempts!==8n||(metadata as Record<string,JsonValue>).queuedJobs!==8n||state.concepts.length!==10||state.statements.length!==8||await readback.scalar(store,'select legacy_imported=1 and relation_semantics_version=1 from nal_state where id=1')!==1n||!rustEqual(await fixture.note(store,note),document))throw new Error('the original complete bootstrap branches/queue/metadata/Core note changed');
  return{note,document,queue,state,metadata,failures:[{failure:malformed,queueInsertAttempts:malformedAttempts,sameCompleteSqlSnapshot:true},{failure:conflict,queueInsertAttempts:conflictAttempts,sameCompleteSqlSnapshot:true}]};
}
export async function orderedAndFinal(store:AppStore,service:LiteratureTraceService,key:string,state:NalState,target:string):Promise<JsonValue[]>{
  const attempts=new BigUint64Array(new SharedArrayBuffer(8)),db=await store.connection();
  try{await db.raw.createScalarFunction('observe_mutation_cli_statement',0,{utf8:true},()=>{Atomics.add(attempts,0,1n);return 0n;});await db.raw.exec("create temp trigger observe_mutation_cli_statement after insert on nal_statements\n            when new.id in ('mutation-prefix-first','mutation-final-load','mutation-revision-fault')\n            begin select observe_mutation_cli_statement(); end;\n            create temp trigger fail_mutation_cli_first before insert on nal_statements\n            when new.id='mutation-prefix-first' begin select observe_mutation_cli_statement();\n            select raise(abort,'synthetic first mutation insert failure'); end;");}finally{await db.close();}
  const first=statement('mutation-prefix-first',term(target),paper()),later={...statement('mutation-prefix-later',term(target),term(target)),origin:'legacy'};
  let firstSql:JsonValue;
  try{firstSql=await rejected(store,service,key,{kind:'add_statements',statements:[first,later]},state.revision,{code:'storage_error',message:'关系存储失败，请重试',phase:'statementInsert'});}finally{await exec(store,'drop trigger fail_mutation_cli_first');}
  const firstAttempts=Atomics.load(attempts,0);if(firstAttempts!==1n)throw new Error('later identity rejection skipped the first actual INSERT error');
  const missing=statement('mutation-prefix-later',term('mutation-missing-concept'),term(target)),laterTerm=await rejected(store,service,key,{kind:'add_statements',statements:[first,missing]},state.revision,{code:'invalid_input',message:'概念或活跃文献已不存在，请刷新',phase:'termRead'}),laterAttempts=Atomics.load(attempts,0)-firstAttempts;
  if(laterAttempts!==1n)throw new Error('later term rejection did not follow one attempted INSERT');
  const results:JsonValue[]=[{failure:firstSql,firstInsertAttempts:firstAttempts,earlierSqlWon:true},{failure:laterTerm,firstInsertAttempts:laterAttempts,wholeBatchRolledBack:true}];
  const faults:readonly [string,string,string,Expected][]=[
    ['mutation-final-load','corrupt_mutation_cli_final',`create temp trigger corrupt_mutation_cli_final after insert on nal_statements
          when new.id='mutation-final-load' begin
          insert into nal_statements(id,subject,predicate,origin)
          values('mutation-invalid-final-fact','{"kind":"variable","name":"not-a-fact"}',new.predicate,'human'); end;`,{code:'invalid_input',message:'关系数据结构无效',phase:'finalLoad'}],
    ['mutation-revision-fault','fail_mutation_cli_revision',"create temp trigger fail_mutation_cli_revision before update of revision on nal_state\n          when exists(select 1 from nal_statements where id='mutation-revision-fault')\n          begin select raise(abort,'synthetic mutation final revision failure'); end;",{code:'storage_error',message:'关系存储失败，请重试',phase:'revision'}]
  ];
  for(const[id,trigger,sql,expected]of faults){
    const before=Atomics.load(attempts,0);await exec(store,sql);let failure:JsonValue;
    try{failure=await rejected(store,service,key,{kind:'add_statements',statements:[statement(id,term(target),paper())]},state.revision,expected);}finally{await exec(store,`drop trigger ${trigger}`);}
    const inserted=Atomics.load(attempts,0)-before;if(inserted!==1n)throw new Error('terminal mutation fault did not follow its actual INSERT');results.push({failure,statementInsertAttempts:inserted,wholeMutationRolledBack:true});
  }
  await exec(store,'drop trigger observe_mutation_cli_statement');return results;
}
