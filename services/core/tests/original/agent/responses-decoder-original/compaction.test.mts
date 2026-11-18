// Original responses_decoder/compaction.rs two inline collector tests.
// Fixed Codex compact_remote_v2.rs collector; Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ResponsesDecoder,wire,failure} from './fixture.mts';
test('completed_ignores_additive_status_but_still_requires_one_candidate',()=>{
  const value=ResponsesDecoder.forCompaction('fixture',4096n),item={type:'compaction',encrypted_content:'opaque'};
  value.decode(wire({type:'response.output_item.done',item}));
  const events=value.decode(wire({type:'response.completed',response:{id:'r1',status:'future-status'}}));
  assert.ok(events.some(event=>event.kind==='completed'));assert.deepEqual(value.takeCompletedCompaction(),item);
  const empty=ResponsesDecoder.forCompaction('fixture',4096n);
  assert.throws(()=>empty.decode(wire({type:'response.completed',response:{id:'r2',status:'future-status'}})));
});
test('completed_payload_cannot_substitute_for_a_missing_done_item',()=>{
  let value=ResponsesDecoder.forCompaction('fixture',4096n);const item={type:'compaction',encrypted_content:'opaque'};
  assert.deepEqual(value.decode(wire({type:'response.output_item.done',item})),[]);
  const events=value.decode(wire({type:'response.completed',response:{id:'r1'}}));
  assert.equal(events.length,2);assert.equal(events[0]?.kind,'startedWithoutModel');assert.equal(events[1]?.kind,'completed');
  assert.deepEqual(value.takeCompletedCompaction(),item);
  value=ResponsesDecoder.forCompaction('fixture',4096n);
  value.decode(wire({type:'response.created',response:{id:'r1',model:'fixture'}}));
  assert.throws(()=>value.takeCompletedCompaction(),failure('IncompleteStream'));
  assert.throws(()=>value.decode(wire({type:'response.completed',response:{id:'r1',model:'fixture',status:'completed',output:[item]}})),failure('InvalidStream'));
});
