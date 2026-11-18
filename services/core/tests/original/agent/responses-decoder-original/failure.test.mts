// Original responses_decoder/failure.rs two inline failure classification tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decode} from '../../../../src/agent/model/responses-decoder/failure.mts';
import {ResponsesDecoder,nativeScope,wire,failure} from './fixture.mts';
test('normal_and_compaction_streams_preserve_failure_categories_and_close',()=>{
  const cases=[['context_length_exceeded','ContextWindowExceeded'],['organization_usage_limit_exceeded','UsageLimitReached'],
    ['server_is_overloaded','ServerOverloaded'],['server_overloaded','ServerOverloaded'],['server_error','InternalServerError'],
    ['rate_limit_exceeded','RateLimited'],['invalid_prompt','InvalidRequest'],['invalid_api_key','Authentication'],['unknown','Unavailable']];
  for(const [code,expected] of cases)for(const compact of [false,true])for(let envelope=0;envelope<3;envelope++) {
    const value=compact?ResponsesDecoder.forCompaction('fixture',4096n):ResponsesDecoder.new(nativeScope(),4096n,1n);
    value.decode(wire({type:'response.created',response:{id:'r',model:'fixture'}}));
    const error={code:code!,message:'Private provider content'};
    const event=envelope===0?{type:'response.failed',response:{error}}:envelope===1?{type:'error',error}:{type:'error',code:code!};
    assert.throws(()=>value.decode(wire(event)),failure(expected!));
    assert.throws(()=>value.decode(wire(event)),failure('InvalidStream'));
    assert.throws(()=>value.takeCompletedOutput(),failure('IncompleteStream'));
  }
});
test('messages_and_non_string_codes_cannot_claim_a_failure_category',()=>{
  for(const code of [null,17n,{code:'context_length_exceeded'}]) {
    const event:JsonValue={type:'error',code,message:'context_length_exceeded server_error'};
    assert.equal(decode(event,'error').code,'Unavailable');
  }
});
