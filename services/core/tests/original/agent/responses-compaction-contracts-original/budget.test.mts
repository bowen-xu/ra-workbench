// Original compaction_input/budget/tests.rs four tests. Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import {accounting} from '@research-assistant/agent-core/context';
import type {ModelMessage,ToolDefinition} from '@research-assistant/agent-core/model';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {trimBody,TRUNCATED} from '../../../../src/agent/model/responses-transport/compaction-input/budget.mts';
import {fixture,output,mutable,borrowMutable,record,array,canonical,parse,failure} from './budget-fixture.mts';
test('only_contiguous_tail_is_rewritten_until_the_producer_window_fits',()=>{
  const [request,context]=fixture();
  const original={input:[{role:'developer',content:'rules'},output('earlier'),output('last'),{type:'compaction_trigger'}]};
  const body=mutable(original);trimBody(body,request,context);
  assert.deepEqual(body.input[1],original.input[1]);assert.equal(record(body.input[2]!).output,TRUNCATED);
  for(const key of ['id','call_id','success','metadata'])assert.deepEqual(record(body.input[2]!)[key],record(original.input[2]!)[key]);
  assert.deepEqual(body.input[3],original.input[3]);assert.deepEqual(original.input[2],output('last'));
  const other=fixture()[1];assert.ok(other.budget);borrowMutable(other.budget).context_window_tokens=10000n;
  const fresh=mutable(original);trimBody(fresh,request,other);
  assert.deepEqual(fresh,original,'later attempt starts from the source, not the earlier rewrite');
});
test('unsupported_tail_item_is_a_boundary_and_search_status_remains_original',()=>{
  const [request,context]=fixture();assert.ok(context.budget);borrowMutable(context.budget).context_window_tokens=200n;
  const original={input:[output('earlier'),{role:'user',content:'boundary'},
    {type:'tool_search_output',call_id:'search',tools:[{schema:'large'.repeat(100)}],status:'completed',execution:'server',metadata:42n}]};
  const body=mutable(original);trimBody(body,request,context);
  assert.deepEqual(body.input[0],original.input[0]);assert.deepEqual(body.input[1],original.input[1]);
  assert.deepEqual(record(body.input[2]!).tools,[]);
  for(const key of ['call_id','status','execution','metadata'])assert.deepEqual(record(body.input[2]!)[key],record(original.input[2]!)[key]);
  assert.ok(encodeCanonicalJsonValue(body).length>160,'rewriting need not guarantee fit');
});
test('unknown_capacity_unknown_estimator_and_foreign_model_do_not_guess',()=>{
  const [request,context]=fixture(),original={input:[output('one')]},body=mutable(original);
  borrowMutable(context).budget=null;trimBody(body,request,context);assert.deepEqual(body,original);
  borrowMutable(context.model).revision=null;assert.throws(()=>trimBody(body,request,context),failure('InvalidRequest'));
  class Unknown extends accounting.ContextTokenEstimator {
    estimate(_messages:readonly ModelMessage[],_tools:readonly ToolDefinition[]):bigint|null{return 1n;}
  }
  const unknown=fixture()[1];unknown.estimator=new Unknown();trimBody(body,request,unknown);assert.deepEqual(body,original);
});
test('rewriting_custom_output_preserves_the_local_error_envelope',()=>{
  const [request,context]=fixture();assert.ok(context.budget);borrowMutable(context.budget).context_window_tokens=200n;
  const body={input:[{type:'custom_tool_call_output',call_id:'custom',
    output:canonical({is_error:true,content:'large'.repeat(100)}),success:false}]};
  trimBody(body,request,context);const envelope=parse(body.input[0]!.output);
  assert.deepEqual(envelope,{is_error:true,content:TRUNCATED});assert.equal(body.input[0]!.success,false);
});
