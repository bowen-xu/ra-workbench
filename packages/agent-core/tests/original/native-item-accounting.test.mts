// Original native_item_history/accounting.rs at c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {accounting,compaction,checkpoint} from '@research-assistant/agent-core/context';
import {intentFromCall} from '@research-assistant/agent-core/model';
import type {ModelMessage} from '@research-assistant/agent-core/model';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
function legacy(rawArgumentsJson:string|null):ModelMessage[]{return[{kind:'user',content:[{kind:'text',text:'question'}],sourceItemId:null},{kind:'assistant',content:[],phase:null,toolCalls:[{namespace:null,callId:'call',name:'read',arguments:{q:1n},rawArgumentsJson}]},{kind:'toolResult',callId:'call',content:'done',isError:false}];}
const hash=(messages:readonly ModelMessage[])=>compaction.compactHistory(messages,65536n,65536n).record.history_sha256;
const codec=defineSerde<readonly checkpoint.StoredMessage[]>({kind:'array',item:checkpoint.StoredMessageSerde.shape});
test('legacy_raw_arguments_are_measured_and_invalid_raw_intent_is_unknown',()=>{
 const estimator=new accounting.Utf8JsonTokenEstimator(),plain=estimator.estimate(legacy(null),[]),exactMessages=legacy('{'+ ' '.repeat(1024)+'"q":1}'),exact=estimator.estimate(exactMessages,[]);assert.notEqual(plain,null);assert.notEqual(exact,null);assert.equal((exact??0n)-(plain??0n),256n);assert.doesNotThrow(()=>compaction.compactHistory(legacy(null),512n,512n));assert.throws(()=>compaction.compactHistory(exactMessages,512n,512n));assert.equal(estimator.estimate(legacy('{"q":2}'),[]),null);
});
test('legacy_raw_whitespace_participates_in_history_hash',()=>{const plain=legacy(null),compact=legacy('{"q":1}'),spaced=legacy('{\n "q" : 1\n}');assert.notEqual(hash(compact),hash(spaced));assert.notEqual(hash(plain),hash(compact));assert.equal(hash(plain),hash(legacy(null)));});
test('parsed_call_namespace_survives_checkpoint_and_changes_accounting_and_identity',()=>{
 const plain=legacy(null),namespaced=legacy(null),assistant=namespaced[1];if(assistant?.kind!=='assistant')throw new Error('original assistant');const call=assistant.toolCalls[0];if(call===undefined)throw new Error('original call');const changed={...call,namespace:'命名🦀'.repeat(100)};namespaced[1]={...assistant,toolCalls:[changed]};assert.equal(intentFromCall(changed).namespace,changed.namespace);assert.deepEqual(checkpoint.restoreMessages(checkpoint.storeMessages(namespaced),()=>null),namespaced);
 const encoded=codec.encode(checkpoint.storeMessages(plain));assert.ok(!new TextDecoder().decode(encoded).includes('namespace'));assert.deepEqual(checkpoint.restoreMessages(codec.decode(encoded),()=>null),plain);const estimator=new accounting.Utf8JsonTokenEstimator();assert.ok((estimator.estimate(namespaced,[])??0n)>(estimator.estimate(plain,[])??0n));assert.notEqual(hash(plain),hash(namespaced));
});
