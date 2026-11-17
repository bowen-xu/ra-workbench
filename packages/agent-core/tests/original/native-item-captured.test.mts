// Original native_item_history/captured.rs at c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ModelError,validateModelRequest} from '@research-assistant/agent-core/model';
import type {CapturedHistoryRef,ModelMessage} from '@research-assistant/agent-core/model';
import {request,capabilities,complete,native,uuid} from './native-item-fixture.mts';
const invalid=(error:unknown)=>error instanceof ModelError&&error.code==='InvalidRequest';
test('captured_history_rejects_invalid_ranges_nil_or_repeated_fact_identities',()=>{
 const baseline=request();validateModelRequest(baseline,capabilities());const original=baseline.capturedHistory;if(original===null)throw new Error('original capture');const first=original.turns[0];if(first===undefined)throw new Error('original turn');
 const cases:CapturedHistoryRef[]=[{...original,afterSeq:9n},{...original,throughSeq:9007199254740992n},{...original,conversationId:uuid(0)},{...original,turns:[{...first,turnId:uuid(0)}]},{...original,turns:[first,first]},{...original,turns:[{...first,userItemIds:[...first.userItemIds,uuid(0)]}]},{...original,turns:[{...first,userItemIds:[...first.userItemIds,uuid(10)]}]},{...original,turns:[first,{turnId:uuid(5),userItemIds:[uuid(10)]}]}];
 for(const capturedHistory of cases)assert.throws(()=>validateModelRequest({...request(),capturedHistory},capabilities()),invalid);
});
test('canonical_tool_intents_keep_pairing_barriers_across_native_only_items',()=>{
 const call=complete({type:'toolCall',callId:'call',name:'read',rawArgumentsJson:'{}',namespace:null},native('function_call','fc'));const messages:ModelMessage[]=[...request().messages,{kind:'canonicalOutput',item:call},{kind:'canonicalOutput',item:complete(null,native('reasoning','r'))}];
 assert.throws(()=>validateModelRequest(request(messages),capabilities()),invalid);messages.push({kind:'toolResult',callId:'other',content:'done',isError:false});assert.throws(()=>validateModelRequest(request(messages),capabilities()),invalid);messages[messages.length-1]={kind:'toolResult',callId:'call',content:'done',isError:false};validateModelRequest(request(messages),capabilities());messages.push({kind:'canonicalOutput',item:call},{kind:'toolResult',callId:'call',content:'again',isError:false});assert.throws(()=>validateModelRequest(request(messages),capabilities()),invalid);
});
