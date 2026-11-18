// Original model/responses_accounting.rs two inline tests, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ResponsesContextEstimator} from '../../../../src/agent/model/responses-accounting.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
test('opaque_heuristic_has_saturating_overhead_and_does_not_count_json_as_text',()=>{
  const estimator=new ResponsesContextEstimator();
  for (const [len,tokens] of [[0,0n],[867,0n],[872,1n],[12000,2088n]] as const) {
    const item={type:'compaction',encrypted_content:'a'.repeat(len),vendor_field:'extra metadata'.repeat(100)};
    assert.equal(estimator.estimateCompaction({kind:'remote_opaque',value:item}),tokens);
  }
  assert.equal(estimator.estimateCompaction({kind:'remote_opaque',value:{type:'other',encrypted_content:'x'}}),null);
  assert.equal(estimator.estimateCompaction({kind:'remote_window',value:[]}),0n);
});
test('complete_wire_window_estimation_keeps_unknown_media_and_items_unknown',()=>{
  const estimator=new ResponsesContextEstimator();
  const estimate=(items:JsonValue[])=>estimator.estimateCompaction({kind:'remote_window',value:items});
  const tokens=estimate([{role:'developer',content:'rules'},{type:'tool_search_output',tools:[{name:'read'}]}]);
  assert.ok(tokens!==null && tokens>0n);
  assert.equal(estimate([{type:'compaction',encrypted_content:'a'.repeat(12000)}]),2088n);
  assert.equal(estimate([{type:'future_provider_item',payload:'unknown'}]),null);
  for (const media of ['input_image','input_audio']) {
    assert.equal(estimate([{type:'message',role:'user',content:[{type:media,data:'binary'}]}]),null);
  }
});
