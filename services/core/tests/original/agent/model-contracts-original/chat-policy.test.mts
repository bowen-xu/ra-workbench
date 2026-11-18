// Original model/chat_policy.rs two inline tests, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {apply,ChatRequestPolicy} from '../../../../src/agent/model/chat-policy.mts';
import type {ModelRequest} from '@research-assistant/agent-core/model';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

function request(): ModelRequest {
  return {capturedHistory:null, requestId:randomUUID(),
    model:{providerId:'deepseek',modelId:'fixture',revision:null},reasoningEffort:null,
    messages:[{kind:'user',content:[{kind:'text',text:'Explain'}],sourceItemId:null}],
    tools:[],parallelToolCalls:false,maxOutputTokens:100n};
}
test('explicit_non_thinking_policy_never_downgrades_effort_or_crosses_provider', () => {
  let input = request();
  let body: Record<string,JsonValue> = {model:'fixture'};
  apply(ChatRequestPolicy.DeepSeekNonThinking,input,body);
  assert.equal((body.thinking as Record<string,JsonValue>).type,'disabled');
  input = {...input,reasoningEffort:'high'};
  const original: Record<string,JsonValue> = {model:'fixture'};
  body = structuredClone(original);
  assert.throws(() => apply(ChatRequestPolicy.DeepSeekNonThinking,input,body));
  assert.deepEqual(body,original);
  input = {...input,reasoningEffort:null,model:{...input.model,providerId:'qwen'}};
  assert.throws(() => apply(ChatRequestPolicy.DeepSeekNonThinking,input,body));
  apply(ChatRequestPolicy.ProviderDefault,input,body);
  assert.deepEqual(body,original);
});
test('json_object_policy_is_provider_neutral_and_preserves_other_fields', () => {
  const body: Record<string,JsonValue> = {model:'fixture',stream:true};
  apply(ChatRequestPolicy.JsonObject,request(),body);
  assert.equal((body.response_format as Record<string,JsonValue>).type,'json_object');
  assert.equal(body.stream,true);
});
