// Original responses_continuation/tests/phases.rs: five complete phase/decoder fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ModelIdentitySerde} from '@research-assistant/agent-core/protocol';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ResponsesContinuation,projectOutput} from '../../../../src/agent/model/responses-continuation.mts';
import {ResponsesDecoder} from '../../../../src/agent/model/responses-decoder.mts';
import {account,model,input,receipt,mutable,record,array,wire,parse,failure} from './fixture.mts';

test('ordered_messages_and_native_phases_survive_checkpoint_restore',async()=>{
  const scope=randomUUID(),state=ResponsesContinuation.new(scope,model(),32768n),original=input();
  state.prepareSync(account,model(),mutable(original));
  const output:JsonValue[]=[
    {type:'message',id:'m1',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Inspecting'}]},
    {type:'function_call',id:'f1',call_id:'call-1',name:'read',arguments:'{}'},
    {type:'message',id:'m2',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Waiting for source'}]},
  ];
  const normalizedOutput=projectOutput(output);
  assert.equal(record(normalizedOutput[0]!).phase,'commentary');
  assert.equal(record(normalizedOutput[1]!).type,'function_call');
  assert.equal(record(array(record(normalizedOutput[2]!).content!)[0]!).text,'Waiting for source');
  await state.preserve(receipt(mutable(original),mutable(original),mutable(output)));
  const restored=ResponsesContinuation.restore(scope,model(),32768n,state.encodeCheckpoint());
  const result={type:'function_call_output',call_id:'call-1',output:'source'};
  const normalized=[...mutable(original),...normalizedOutput,mutable(result)];
  const prepared=restored.prepareSync(account,model(),mutable(normalized));
  const expected=[...original,...output,result];
  assert.deepEqual(prepared,expected);
  record(normalized[1]!).phase='final_answer';
  assert.throws(()=>restored.prepareSync(account,model(),normalized),failure('InvalidRequest'));
});
test('unknown_message_phase_stays_unknown_in_normalized_history',()=>{
  const output=[{type:'message',id:'m1',role:'assistant',phase:'future_phase',content:[{type:'output_text',text:'text'}]}];
  const projected=projectOutput(output);
  assert.ok(!Object.hasOwn(record(projected[0]!),'phase'));
  assert.equal(record(array(record(projected[0]!).content!)[0]!).text,'text');
});
test('durable_results_reconcile_calls_with_interleaved_commentary',()=>{
  const scope=randomUUID();
  const call={type:'function_call',call_id:'native',name:'read',arguments:'{}'};
  const commentary={type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Reading'}]};
  const result={type:'function_call_output',call_id:'native',output:'source'};
  const identity=writeShape(ModelIdentitySerde.shape,model()) as JsonValue;
  const encoded=wire({schema_version:2n,scope_id:scope,model:identity,credential_scope:randomUUID(),
    checkpoint:{request_id:randomUUID(),actual_model:mutable(identity),
      normalized_prefix:[mutable(call),mutable(commentary)],wire_prefix:[mutable(call),mutable(commentary)]}});
  const completed=ResponsesContinuation.restore(scope,model(),16384n,encoded).withDurableToolResults([result]);
  const saved=record(parse(completed.encodeCheckpoint()));
  const prefix=array(record(saved.checkpoint!).wire_prefix!);
  assert.deepEqual(prefix[1],commentary);assert.deepEqual(prefix[2],result);
  const invalid=record(parse(encoded));
  record(array(record(invalid.checkpoint!).normalized_prefix!)[1]!).role='user';
  const broken=ResponsesContinuation.restore(scope,model(),16384n,wire(invalid));
  assert.throws(()=>broken.withDurableToolResults([result]));
});
test('added_only_phase_continues_after_decoder_and_checkpoint_restore',async()=>{
  const identity=model(),scope=randomUUID();
  const decoder=ResponsesDecoder.new({model:mutable(identity),account_scope:account},32768n,2n);
  const finalItem={id:'m1',type:'message',role:'assistant',content:[{type:'output_text',text:'Inspecting'}]};
  const addedItem={...mutable(finalItem),phase:'commentary'};
  for (const event of [
    {type:'response.created',response:{id:'r1',model:identity.modelId}},
    {type:'response.output_item.added',item:addedItem},
    {type:'response.output_item.done',item:finalItem},
    {type:'response.completed',response:{id:'r1',model:identity.modelId,status:'completed',end_turn:false,output:[finalItem]}},
  ]) decoder.decode(wire(event));
  const output=decoder.takeCompletedOutput();assert.ok(output);
  assert.equal(record(output[0]!).phase,'commentary');
  const original=input(),state=ResponsesContinuation.new(scope,model(),32768n);
  state.prepareSync(account,model(),mutable(original));
  await state.preserve(receipt(mutable(original),mutable(original),mutable(output)));
  const restored=ResponsesContinuation.restore(scope,model(),32768n,state.encodeCheckpoint());
  const message={type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Inspecting'}]};
  const normalized=[...mutable(original),message],expected=[...original,...output];
  assert.deepEqual(restored.prepareSync(account,model(),normalized),expected);
});
test('sparse_codex_done_items_continue_with_their_resolved_ids_after_reopen',async()=>{
  const scope=randomUUID();
  const decoder=ResponsesDecoder.new({model:model(),account_scope:account},32768n,2n);
  for (const text of ['Inspecting','Ready']) decoder.decode(wire({type:'response.output_item.done',item:{
    type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text}]}}));
  decoder.decode(wire({type:'response.completed',response:{id:'r1'}}));
  const output=decoder.takeCompletedOutput();assert.ok(output);
  assert.notDeepEqual(record(output[0]!).id,record(output[1]!).id);
  assert.ok(output.every(item=>{const id=record(item).id;assert.equal(typeof id,'string');return (id as string).startsWith('msg_');}));
  const original=input(),state=ResponsesContinuation.new(scope,model(),32768n);
  state.prepareSync(account,model(),mutable(original));
  await state.preserve(receipt(mutable(original),mutable(original),mutable(output)));
  const restored=ResponsesContinuation.restore(scope,model(),32768n,state.encodeCheckpoint());
  const normalized=[...mutable(original),...projectOutput(output)];
  assert.deepEqual(restored.prepareSync(account,model(),normalized),[...original,...output]);
});
