/** All thirteen original read-only queue-start proof regressions. */
import assert from'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';import{rm}from'node:fs/promises';import path from'node:path';
import{AgentEvent,encodeAgentEvent,type EventPayload}from'@research-assistant/agent-core/protocol';
import{encodeCanonicalJsonValue,decodeJsonValue,encodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';import{AgentExecutionMode}from'../../../services/core/src/agent/execution-profile.mts';
import{prepared,preparedWithModel,admitted,cause,append,changes,assertRecord,assertStarted}from'./queued-start-fixture.mts';

test('started_history_remains_observable_when_its_model_has_no_current_execution_profile',async()=>{
 const{f,intent,record}=await preparedWithModel({providerId:'deepseek',modelId:'retired-historical-model',revision:'historical-revision'});await admitted(f,intent,record);
 assert.equal(cause(await f.db.inspectQueueStart(intent)),'queue_start_mode_mismatch');await append(f,record,true);await f.db.materialize();const before=await changes(f);
 assertStarted(await f.db.inspectQueueStart(intent),record.turn_id);assert.equal(await changes(f),before);await f.close();
});
test('original_prepared_fact_survives_queue_drift_and_reads_no_mutable_materialization',async()=>{
 const{f,intent,record}=await prepared();await f.edit({kind:'add',input:{id:randomUUID(),text:'later tail',userInput:[],origin:null}});await f.edit({kind:'pause'});
 await rm(path.join(f.store.workspaceResourceDirectory(),intent.manuscriptId,'source/main.tex'));const current=await f.queue(),before=await changes(f),inspection=await f.db.inspectQueueStart(intent);
 assert.equal(inspection.kind,'confirmed');if(inspection.kind!=='confirmed')throw new Error('confirmed');assert.equal(inspection.fact.kind,'Prepared');if(inspection.fact.kind!=='Prepared')throw new Error('prepared');assertRecord(inspection.fact.record,record);
 assert.equal(await changes(f),before);assert.ok((await f.queue()).equals(current));await f.close();
});
test('exact_admitted_fact_does_not_resume_later_pause_and_never_returns_old_queue_snapshot',async()=>{
 const{f,intent,record}=await prepared();await admitted(f,intent,record);await f.edit({kind:'add',input:{id:randomUUID(),text:'retained tail',userInput:[],origin:null}});await f.edit({kind:'pause'});
 const current=await f.queue(),before=await changes(f),inspection=await f.db.inspectQueueStart(intent);assert.equal(inspection.kind,'confirmed');if(inspection.kind!=='confirmed')throw new Error('confirmed');assert.equal(inspection.fact.kind,'Admitted');if(inspection.fact.kind!=='Admitted')throw new Error('admitted');assertRecord(inspection.fact.record,record);
 assert.equal(await changes(f),before);assert.ok((await f.queue()).equals(current));await f.close();
});
test('every_original_identity_and_mode_is_checked_before_confirming_admission',async()=>{
 const{f,intent,record}=await prepared();await admitted(f,intent,record);
 for(let variant=0;variant<8;variant++){
  const wrong={...intent,model:structuredClone(intent.model)};
  switch(variant){case 0:wrong.inputId=randomUUID();break;case 1:wrong.expectedRevision++;break;case 2:wrong.requestId=randomUUID();break;case 3:wrong.manuscriptId=randomUUID();break;case 4:wrong.contextSnapshotId=randomUUID();break;case 5:wrong.model={...wrong.model,revision:'other'};break;case 6:wrong.conversationId=randomUUID();break;default:wrong.mode=AgentExecutionMode.ChatGptDefault;break;}
  assert.equal((await f.db.inspectQueueStart(wrong)).kind,'unconfirmed');
 }await f.close();
});
test('legacy_prepared_and_corrupt_admission_are_not_fabricated_execution_proofs',async()=>{
 const{f,intent,record}=await prepared();await f.db.raw.run(sql=>sql.run('delete from data_sql_operation_receipts where operation_id=?1',[intent.requestId]));
 assert.equal(cause(await f.db.inspectQueueStart(intent)),'queue_start_legacy_preparation_unconfirmed');await admitted(f,intent,record);
 const admittedValue=await f.db.inspectQueueStart(intent);assert.equal(admittedValue.kind,'confirmed');if(admittedValue.kind!=='confirmed')throw new Error('confirmed');assert.equal(admittedValue.fact.kind,'Admitted');
 await f.db.raw.run(sql=>sql.run("update agent_input_queue_admissions set result_json=json_set(result_json,'$.revision',999) where input_id=?1",[intent.inputId]));
 assert.equal(cause(await f.db.inspectQueueStart(intent)),'queue_start_admission_snapshot_invalid');await f.close();
});
test('pending_start_is_not_projected_or_misclassified_as_unstarted_or_missing',async()=>{
 const{f,intent,record}=await prepared();await admitted(f,intent,record);await append(f,record,true);
 const head=()=>f.db.raw.run(async sql=>BigInt((await sql.get('select materialized_position from data_runtime_state')).materialized_position));
 const before=await head();assert.equal(cause(await f.db.inspectQueueStart(intent)),'queue_start_pending_history_unconfirmed');assert.equal(await head(),before);
 await f.db.materialize();assertStarted(await f.db.inspectQueueStart(intent),record.turn_id);await f.close();
});
test('closed_or_blocked_owner_keeps_sufficient_facts_but_cannot_prove_a_missing_start',async()=>{
 const blocked=await prepared();await admitted(blocked.f,blocked.intent,blocked.record);assert.ok(blocked.f.db.owner);await blocked.f.db.owner.materializeGuard(async guard=>{guard.block();});
 const proof=await blocked.f.db.inspectQueueStart(blocked.intent);assert.equal(proof.kind,'confirmed');if(proof.kind!=='confirmed')throw new Error('confirmed');assert.equal(proof.fact.kind,'Admitted');
 const missing={...blocked.intent,inputId:randomUUID(),requestId:randomUUID()};assert.equal(cause(await blocked.f.db.inspectQueueStart(missing)),'owner_blocked_receipt_unconfirmed');
 const closed=await prepared();await admitted(closed.f,closed.intent,closed.record);await append(closed.f,closed.record,true);await closed.f.db.materialize();await closed.f.db.shutdown();const before=await changes(closed.f),started=await closed.f.db.inspectQueueStart(closed.intent);
 assert.equal(started.kind,'confirmed');if(started.kind!=='confirmed')throw new Error('confirmed');assert.equal(started.fact.kind,'Started');if(started.fact.kind!=='Started')throw new Error('started');assert.equal(started.fact.outcome,'completed');assert.equal(await changes(closed.f),before);
 assert.equal(cause(await closed.f.db.inspectQueueStart({...closed.intent,inputId:randomUUID(),requestId:randomUUID()})),'owner_closed_receipt_unconfirmed');await blocked.f.close();await closed.f.close();
});
test('open_sql_transaction_does_not_commit_or_install_a_writer_during_status',async()=>{
 const{f,intent}=await prepared();await f.db.raw.run(sql=>sql.exec('begin deferred'));assert.equal(cause(await f.db.inspectQueueStart(intent)),'sql_transaction_open');
 await f.db.raw.run(async sql=>{assert.ok(sql.inTransaction);await sql.exec('rollback');});await f.close();
});
test('sqlite_read_failures_retain_codes_and_original_fence_diagnostic_without_writes',async()=>{
 for(const fenceFailure of[false,true]){
  const{f,intent}=await prepared();await f.db.raw.run(sql=>sql.exec(fenceFailure?'alter table data_runtime_state rename to unavailable_start_state':'alter table agent_input_queue_admissions rename to unavailable_start_admissions'));
  const before=await changes(f),inspection=await f.db.inspectQueueStart(intent);assert.equal(inspection.kind,'unconfirmed','failed SQL read must remain unconfirmed');if(inspection.kind!=='unconfirmed')throw new Error('failed SQL read must remain unconfirmed');const detail=inspection.detail;
  assert.equal(detail.operationId,intent.requestId);assert.notEqual(detail.epoch,null);assert.equal(detail.sqlFence,'0');assert.equal(detail.sqliteCode,'Unknown');assert.equal(detail.sqliteExtendedCode,1);
  assert.equal(detail.phase,fenceFailure?'status':'queue-start-status');assert.equal(detail.safeCause,fenceFailure?'sql_registration_failed':'queue_start_admission_unavailable');
  assert.ok(!JSON.stringify(detail).includes('unavailable_start_'));assert.equal(await changes(f),before);await f.close();
 }
});
test('missing_request_is_proved_only_without_any_original_queue_or_history_evidence',async()=>{
 const{f,intent}=await prepared(),inspection=await f.db.inspectQueueStart({...intent,inputId:randomUUID(),requestId:randomUUID()});assert.equal(inspection.kind,'confirmed');if(inspection.kind!=='confirmed')throw new Error('confirmed');assert.equal(inspection.fact.kind,'Missing');await f.close();
});
test('prepared_proof_checks_real_fingerprint_and_the_original_full_queue_payload',async()=>{
 for(const fingerprint of[true,false]){
  const{f,intent}=await prepared();await f.db.raw.run(async sql=>{
   if(fingerprint)await sql.run('update data_sql_operation_receipts set fingerprint=zeroblob(32) where operation_id=?1',[intent.requestId]);
   else{
    const encoded=String((await sql.get('select snapshot_json from agent_input_queues where conversation_id=?1',[intent.conversationId])).snapshot_json),value=decodeJsonValue(Buffer.from(encoded));
    assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));const inputs=value.user_inputs;assert.ok(Array.isArray(inputs));const first=inputs[0];assert.ok(Array.isArray(first));const userInputs=first[1];assert.ok(Array.isArray(userInputs));
    userInputs.push({type:'annotation',source:'source://paper/changed',title:'Changed reference',text:'Different evidence',comment:''});
    await sql.run('update agent_input_queues set snapshot_json=?2 where conversation_id=?1',[intent.conversationId,Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8')]);
   }
  });assert.equal(cause(await f.db.inspectQueueStart(intent)),'queue_start_prepare_proof_invalid');await f.close();
 }
});
test('journal_start_and_terminal_must_match_the_original_request_and_task_kind',async()=>{
 for(let variant=0;variant<4;variant++){
  const{f,intent,record}=await prepared();await admitted(f,intent,record);await append(f,record,true);await f.db.materialize();
  const[ordinal,jsonPath,value]=variant===0?[0n,'$.requestId',randomUUID()]:variant===1?[0n,'$.payload.taskKind','compact']:variant===2?[0n,'$.payload.contextSnapshotId',randomUUID()]:[1n,'$.requestId',randomUUID()];
  await f.db.raw.run(sql=>sql.run('update agent_items set payload_json=json_set(payload_json,?3,json(?4)) where conversation_id=?1 and ordinal=?2',[intent.conversationId,ordinal,jsonPath,Buffer.from(encodeJsonValue(value)).toString('utf8')]));
  assert.equal((await f.db.inspectQueueStart(intent)).kind,'unconfirmed');await f.close();
 }
});
test('rollback_removes_visible_turn_but_does_not_reinterpret_executed_request_as_unstarted',async()=>{
 const{f,intent,record}=await prepared();await admitted(f,intent,record);const item=randomUUID();
 const payloads:EventPayload[]=[{type:'turnStarted',turnId:record.turn_id,contextSnapshotId:record.context_snapshot_id,model:structuredClone(record.input.model),taskKind:'regular'},
  {type:'itemStarted',turnId:record.turn_id,itemId:item,kind:{type:'userMessage'}},{type:'textDelta',turnId:record.turn_id,itemId:item,text:record.input.text},
  {type:'itemCompleted',turnId:record.turn_id,itemId:item},{type:'turnFinished',turnId:record.turn_id,outcome:'completed'}];
 const events=payloads.map((payload,index)=>AgentEvent.new(record.conversation_id,BigInt(index)+1n,0n,record.request_id,payload));
 await f.db.write(JournalCommand.new(record.conversation_id,randomUUID(),0n,events,null,1790000000000n),{});await f.db.materialize();
 const event=AgentEvent.new(record.conversation_id,6n,0n,randomUUID(),{type:'conversationRolledBack',turnId:record.turn_id,userTurns:1});
 await f.db.raw.run(async sql=>{await sql.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,5,1,?2)',[record.conversation_id,Buffer.from(encodeAgentEvent(event)).toString('utf8')]);await sql.run('update agent_conversations set durable_count=6 where id=?1',[record.conversation_id]);});
 assertStarted(await f.db.inspectQueueStart(intent),record.turn_id);await f.close();
});
