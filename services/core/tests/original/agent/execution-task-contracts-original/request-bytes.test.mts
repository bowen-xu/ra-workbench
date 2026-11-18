// Original execution/request_bytes.rs two inline byte-accounting tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {intentFromCall,type ModelMessage,type ToolCall} from '@research-assistant/agent-core/model';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {messageBytes} from '../../../../src/agent/execution/request-bytes.mts';
test('canonical_and_legacy_calls_charge_the_same_original_arguments',()=>{
  const raw=`{${' '.repeat(1024)}"v":1}`,call:ToolCall={namespace:null,callId:'c',name:'tool',arguments:{v:1n},rawArgumentsJson:raw};
  let expected=BigInt(Buffer.byteLength(raw)+5);
  const legacy=(value:ToolCall):ModelMessage=>({kind:'assistant',content:[],toolCalls:[value],phase:null});
  const canonical=(value:ToolCall):ModelMessage=>({kind:'canonicalOutput',item:{canonicalItemId:null,normalized:{type:'toolCall',...intentFromCall(value)},native:null}});
  assert.equal(messageBytes([legacy(call)]),expected);assert.equal(messageBytes([canonical(call)]),expected);
  const namespaced={...call,namespace:'命名🦀'};expected+=BigInt(encodeCanonicalJsonValue(namespaced.namespace).length);
  assert.equal(messageBytes([legacy(namespaced)]),expected);assert.equal(messageBytes([canonical(namespaced)]),expected);
});
test('common_namespace_bytes_are_charged_even_without_a_native_template',()=>{
  const item=(namespace:string|null):ModelMessage=>({kind:'canonicalOutput',item:{canonicalItemId:null,native:null,
    normalized:{type:'toolCall',callId:'c',name:'read',rawArgumentsJson:'{',namespace}}});
  const baseline=messageBytes([item(null)]);assert.notEqual(baseline,null);
  const namespace='命名🦀'.repeat(100);
  assert.equal(messageBytes([item(namespace)]),baseline!+BigInt(encodeCanonicalJsonValue(namespace).length));
  assert.equal(messageBytes([item('\0')]),baseline!+8n);
});
