// Original responses_continuation/captured.rs inline test and its exact error-result views.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {boundedToolOutput} from '@research-assistant/agent-core/model/tool-output';
import type {Checkpoint} from '../../../../src/agent/model/responses-continuation.mts';
import {reconcileFullToolResult} from '../../../../src/agent/model/responses-continuation/captured.mts';
import {model,mutable,canonical} from './fixture.mts';

test('error_result_rewrite_requires_full_original_and_a_valid_view',()=>{
  const full='错误"\\🦀'.repeat(60);
  const old={type:'function_call_output',call_id:'call',output:canonical({is_error:true,content:full})};
  const checkpoint:Checkpoint={request_id:randomUUID(),origin_scope_id:null,actual_model:model(),
    normalized_prefix:[mutable(old)],wire_prefix:[mutable(old)],authority_items:null};
  const view=boundedToolOutput(full,64n);assert.notEqual(view,null);
  const current={type:'function_call_output',call_id:'call',output:canonical({is_error:true,content:view!})};
  reconcileFullToolResult(checkpoint,'call',full,true,current);
  assert.deepEqual(checkpoint.normalized_prefix[0],current);assert.deepEqual(checkpoint.wire_prefix[0],current);
  const earlierView=boundedToolOutput(full,96n);assert.notEqual(earlierView,null);
  const earlier={type:'function_call_output',call_id:'call',output:canonical({is_error:true,content:earlierView!})};
  checkpoint.normalized_prefix[0]=mutable(earlier);checkpoint.wire_prefix[0]=earlier;
  reconcileFullToolResult(checkpoint,'call',full,true,current);
  assert.deepEqual(checkpoint.normalized_prefix[0],current);assert.deepEqual(checkpoint.wire_prefix[0],current);
  const before=mutable(checkpoint.normalized_prefix);
  const forged={type:'function_call_output',call_id:'call',output:canonical({is_error:true,content:'forged'})};
  assert.throws(()=>reconcileFullToolResult(checkpoint,'call',full,true,forged));
  assert.deepEqual(checkpoint.normalized_prefix,before);
});
