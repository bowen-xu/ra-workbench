// Original responses_continuation/tests.rs: all twelve original tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {boundedToolOutput} from '@research-assistant/agent-core/model/tool-output';
import {ResponsesContinuation,projectOutput} from '../../../../src/agent/model/responses-continuation.mts';
import {account,otherAccount,nil,model,input,output,receipt,messageOutput,mutable,record,failure} from './fixture.mts';

test('unknown_authoritative_output_is_not_reported_as_a_request_capability',()=>{
  for (const item of [
    {type:'computer_call',id:'unapproved'},
    {type:'message',role:'assistant',content:[{type:'output_audio'}]},
  ]) assert.throws(()=>projectOutput([item]),failure('UnsupportedResponseType'));
});
test('empty_window_is_bound_and_still_requires_its_account_and_model',()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  state.bindWindowSync(account,model(),[]);
  assert.deepEqual(state.prepareSync(account,model(),input()),input());
  assert.throws(()=>state.bindWindowSync(otherAccount,model(),[]),failure('Authentication'));
  const other={...model(),modelId:'different-model'};
  assert.throws(()=>state.bindWindowSync(account,other,[]),failure('UnsupportedCapability'));
});
test('text_candidate_shrinking_keeps_regular_replay_strict_and_account_bound',async()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  state.prepareSync(account,model(),input());
  await state.preserve(receipt(input(),input(),messageOutput('done')));
  const before=state.encodeCheckpoint(),reduced=[{role:'user',content:'handoff'}];
  assert.deepEqual(await state.prepareTextCompactionInput(account,model(),mutable(reduced)),reduced);
  assert.throws(()=>state.prepareSync(account,model(),mutable(reduced)),failure('InvalidRequest'));
  assert.throws(()=>state.prepareTextSync(otherAccount,model(),mutable(reduced)),failure('Authentication'));
  assert.throws(()=>state.prepareTextSync(account,{...model(),modelId:'other'},reduced),failure('InvalidRequest'));
  assert.equal(state.encodeCheckpoint(),before);
});
test('inherited_turn_rebinds_only_host_authority_and_preserves_provider_items',async()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  const authority={role:'developer',content:'old authority'};
  const window=[{role:'developer',content:'provider window item'},{type:'compaction',encrypted_content:'opaque fixture'}];
  state.bindWindowSync(account,model(),window);
  const base=[mutable(authority),...input()],wire=state.prepareSync(account,model(),mutable(base));
  const items=messageOutput('done');
  state.preserveSync(receipt(mutable(base),wire,mutable(items)));
  const historical=[...input(),...projectOutput(items)];
  const changed:JsonValue[]=[{role:'developer',content:'new authority'},...mutable(historical),{role:'user',content:'next'}];
  assert.throws(()=>state.prepareSync(account,model(),mutable(changed)),failure('InvalidRequest'));
  const inherited=state.inheritForTurn(randomUUID(),new Map());
  let expanded=inherited.prepareSync(account,model(),mutable(changed));
  assert.deepEqual(expanded[0],changed[0]);assert.deepEqual(expanded.slice(1,3),window);
  assert.ok(!expanded.some(item=>isDeepStrictEqual(item,authority)));
  const edited=mutable(changed);edited[1]={role:'user',content:'rewritten history'};
  assert.throws(()=>inherited.prepareSync(account,model(),edited),failure('InvalidRequest'));
  const two=[changed[0]!,{role:'system',content:'second current rule'},...changed.slice(1)];
  expanded=inherited.prepareSync(account,model(),mutable(two));
  assert.deepEqual(expanded.slice(0,2),two.slice(0,2));assert.deepEqual(expanded.slice(2,4),window);
});
test('installed_compaction_requires_all_retained_user_inputs',async()=>{
  for (const retained of [[],[{role:'assistant',content:'wrong prefix'}]]) {
    const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
    state.bindCompactionSync(account,model(),{type:'compaction',encrypted_content:'fixture'},1n);
    const normalized=[{role:'developer',content:'authority'},...retained];
    await assert.rejects(state.prepareInput(account,model(),normalized),failure('InvalidRequest'));
  }
});
test('full_window_binding_rejects_malformed_replacement_aliases_and_budget_overflow',async()=>{
  const items=[{type:'unknown_provider_memory',data:'retained'}];
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  for (const malformed of [[{}],['not an item']]) {
    assert.throws(()=>state.bindWindowSync(account,model(),malformed),failure('InvalidStream'));
  }
  const tiny=ResponsesContinuation.new(randomUUID(),model(),1n);
  assert.throws(()=>tiny.bindWindowSync(account,model(),items),failure('BudgetExceeded'));
  state.bindWindowSync(account,model(),items);
  const wire=await state.prepareInput(account,model(),input());
  const received=mutable(receipt(input(),wire,messageOutput('done')));received.model.modelId='alias';
  await assert.rejects(state.preserve(received),failure('UnsupportedCapability'));
  await state.preserve(receipt(input(),[...mutable(items),...input()],messageOutput('done')));
  assert.throws(()=>state.bindWindowSync(account,model(),[{type:'changed_window'}]),failure('InvalidStream'));
  assert.throws(()=>state.bindWindowSync(otherAccount,model(),items),failure('Authentication'));
  state.bindWindowSync(account,model(),items);
});
test('bounded_tool_result_remains_a_strict_continuation_prefix_after_reopen',()=>{
  const scope=randomUUID(),state=ResponsesContinuation.new(scope,model(),16384n),base=input();
  state.prepareSync(account,model(),mutable(base));
  state.preserveSync(receipt(mutable(base),mutable(base),output()));
  const full='🦀result'.repeat(100),bounded=boundedToolOutput(full,64n);assert.notEqual(bounded,null);
  const next=[...mutable(base),...projectOutput(output()),{type:'function_call_output',call_id:'call1',output:bounded!}];
  const wire=state.prepareSync(account,model(),mutable(next));
  assert.equal(record(wire[1]!).encrypted_content,'opaque-fixture');assert.equal(record(wire.at(-1)!).output,bounded);
  const answer=messageOutput('done');state.preserveSync(receipt(mutable(next),mutable(wire),mutable(answer)));
  const restored=ResponsesContinuation.restore(scope,model(),16384n,state.encodeCheckpoint());
  next.push(...projectOutput(answer),{role:'user',content:[{type:'input_text',text:'next'}]});
  const replay=restored.prepareSync(account,model(),mutable(next));
  assert.equal(record(replay[1]!).encrypted_content,'opaque-fixture');assert.equal(record(replay[3]!).output,bounded);
  const changedBound=boundedToolOutput(full,128n);assert.notEqual(changedBound,null);
  record(next[2]!).output=changedBound!;
  assert.throws(()=>restored.prepareSync(account,model(),next),failure('InvalidRequest'));
});
test('restores_opaque_items_and_original_arguments_in_next_tool_round',async()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  await state.prepareInput(account,model(),input());const base=input();
  assert.deepEqual(await state.prepareInput(account,model(),mutable(base)),base);
  await state.preserve(receipt(mutable(base),mutable(base),output()));
  const result={type:'function_call_output',call_id:'call1',output:'source'};
  const normalized=[...mutable(base),...projectOutput(output()),mutable(result)];
  const expanded=await state.prepareInput(account,model(),mutable(normalized));
  assert.deepEqual(expanded,[...base,...output(),result]);
  const answer=[{type:'message',id:'m1',role:'assistant',content:[{type:'output_text',text:'Done'}]}];
  await state.preserve(receipt(mutable(normalized),mutable(expanded),mutable(answer)));
  normalized.push(...projectOutput(answer),{role:'user',content:'again'});
  const finalInput=await state.prepareInput(account,model(),normalized);
  assert.equal(record(finalInput[1]!).encrypted_content,'opaque-fixture');assert.equal(finalInput.length,6);
});
test('rejects_changed_history_model_and_stale_parallel_receipts',async()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  await state.prepareInput(account,model(),input());
  await state.preserve(receipt(input(),input(),output()));
  await assert.rejects(state.prepareInput(account,model(),input()));
  await assert.rejects(state.prepareInput(account,{...model(),modelId:'different'},input()));
  await assert.rejects(state.preserve(receipt(input(),input(),output())));
});
test('budget_failure_keeps_previous_checkpoint_and_owners_are_isolated',async()=>{
  const first=ResponsesContinuation.new(randomUUID(),model(),1024n),second=ResponsesContinuation.new(randomUUID(),model(),1024n);
  await first.prepareInput(account,model(),input());await first.preserve(receipt(input(),input(),output()));
  assert.deepEqual(await second.prepareInput(account,model(),input()),input());
  const normalized=[...input(),...projectOutput(output())];
  const wire=await first.prepareInput(account,model(),mutable(normalized));
  const huge=[{type:'reasoning',encrypted_content:'x'.repeat(2048)}];
  await assert.rejects(first.preserve(receipt(mutable(normalized),mutable(wire),huge)),failure('BudgetExceeded'));
  assert.deepEqual(await first.prepareInput(account,model(),normalized),wire);
});
test('credential_change_cannot_rebind_existing_owner_or_publish_old_output',async()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  await assert.rejects(state.preserve(receipt(input(),input(),output())),failure('Authentication'));
  await state.prepareInput(account,model(),input());
  await assert.rejects(state.prepareInput(otherAccount,model(),input()),failure('Authentication'));
  await assert.rejects(state.prepareInput(nil,model(),input()),failure('Authentication'));
  const wrong=mutable(receipt(input(),input(),output()));wrong.credential_scope_id=otherAccount;
  await assert.rejects(state.preserve(wrong),failure('Authentication'));
  await state.preserve(receipt(input(),input(),output()));
});
test('mid_turn_window_weaves_canonical_before_last_user_and_keeps_tail_after_window',()=>{
  const state=ResponsesContinuation.new(randomUUID(),model(),16384n);
  const window=[
    {type:'message',role:'user',content:[{type:'input_text',text:'old'}]},
    {type:'message',role:'user',content:[{type:'input_text',text:'last'}]},
    {type:'compaction',encrypted_content:'new'},
  ];
  state.bindWindowWithCanonicalSync(account,model(),window,1n);
  const canonical={role:'user',content:[{type:'input_text',text:'current rules'}]},
    tail={role:'user',content:[{type:'input_text',text:'steer after compact'}]};
  assert.deepEqual(state.expandCompaction([mutable(canonical),mutable(tail)],0n),
    [mutable(window[0]),canonical,mutable(window[1]),mutable(window[2]),tail]);
  assert.throws(()=>state.expandCompaction([],0n));
});
