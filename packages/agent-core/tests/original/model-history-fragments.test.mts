// Original tests/model_history/fragments.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {HistoryError,reconstructHistory,reconstructHistoryWithDeveloperContext,reconstructHistoryWithDeveloperFragments} from '@research-assistant/agent-core/model';
import type {ContentPart} from '@research-assistant/agent-core/model';
import {History,uuid,validate} from './model-history-fixture.mts';
const invalidOrder=(error:unknown)=>error instanceof HistoryError&&error.code==='InvalidOrder';
test('pure_image_user_restores_only_bound_content_and_missing_content_is_rejected',()=>{
 const h=new History();h.begin();h.item({type:'userMessage'},'',true);h.end('completed');assert.throws(()=>reconstructHistory(h.projection),error=>error instanceof HistoryError&&error.code==='IncompleteInput');
 const item=h.projection.turn(h.turn)?.itemOrder[0];if(item===undefined)throw new Error('missing original user');const image:ContentPart={kind:'image',mediaType:'image/png',bytes:new TextEncoder().encode('synthetic frozen bytes')};
 const messages=reconstructHistoryWithDeveloperContext(h.projection,new Map(),new Map([[item,[image]]]),new Map(),new Map(),null);assert.deepEqual(messages,[{kind:'user',content:[image],sourceItemId:item}]);
});
test('stopped_hook_context_survives_an_empty_turn_and_precedes_later_input',()=>{
 const h=new History();h.begin();const stopped=h.turn;h.end('canceled');h.begin();h.item({type:'userMessage'},'next input',true);h.end('completed');
 const prefixes=new Map([[stopped,['  hook context\n正文','']]]),messages=reconstructHistoryWithDeveloperContext(h.projection,new Map(),new Map(),new Map(),prefixes,null);
 assert.deepEqual(messages,[{kind:'developer',text:'  hook context\n正文'},{kind:'developer',text:''},{kind:'user',content:[{kind:'text',text:'next input'}],sourceItemId:uuid(h.next)}]);
 assert.throws(()=>reconstructHistoryWithDeveloperContext(h.projection,new Map(),new Map(),new Map(),new Map([[uuid(0),['unbound']]]),null));
});
test('hook_prefix_precedes_surviving_same_turn_steering_after_checkpoint',()=>{
 const h=new History();h.begin();h.item({type:'userMessage'},'covered input',true);h.item({type:'assistantMessage'},'covered response',true);const watermark=h.projection.seq();h.item({type:'userMessage'},'surviving steer',true);h.end('completed');
 const messages=reconstructHistoryWithDeveloperContext(h.projection,new Map([[h.turn,[{kind:'text',text:'covered context'}]]]),new Map(),new Map(),new Map([[h.turn,['after compact']]]),watermark);
 assert.deepEqual(messages,[{kind:'developer',text:'after compact'},{kind:'user',content:[{kind:'text',text:'surviving steer'}],sourceItemId:uuid(h.next)}]);
});
test('checkpoint_tail_excludes_covered_anchors_and_interruption_keeps_committed_policy',()=>{
 const h=new History();h.begin();h.item({type:'assistantMessage'},'old',true);const old=uuid(h.next);h.end('completed');const watermark=h.projection.seq();h.begin();h.item({type:'assistantMessage'},'new',true);const anchor=uuid(h.next);h.item({type:'toolCall',callId:uuid(100),name:'read',providerCallId:null,namespace:null},'{',false);h.end('canceled');
 const messages=reconstructHistoryWithDeveloperFragments(h.projection,new Map(),new Map(),new Map([[anchor,['committed hint']]]),watermark);
 assert.equal(messages.length,2);const omitted=messages[0];assert.ok(omitted?.kind==='assistant'&&omitted.toolCalls.length===0&&omitted.content[0]?.kind==='text'&&omitted.content[0].text.includes('omitted'));assert.deepEqual(messages[1],{kind:'developer',text:'committed hint'});
 assert.throws(()=>reconstructHistoryWithDeveloperFragments(h.projection,new Map(),new Map(),new Map([[old,['covered']]]),watermark),invalidOrder);
});
test('trusted_fragments_preserve_anchors_and_cannot_split_a_tool_batch',()=>{
 const h=new History();h.begin();h.item({type:'userMessage'},'question',true);h.call(100);h.call(101);h.result(100);const early=uuid(h.next);h.result(101);const anchor=uuid(h.next);h.item({type:'userMessage'},'steer',true);h.end('completed');
 const messages=reconstructHistoryWithDeveloperFragments(h.projection,new Map(),new Map(),new Map([[anchor,['remaining 0','prepare']]]),null),index=messages.findIndex(message=>message.kind==='developer');assert.ok(index>=1);assert.equal(messages[index-1]?.kind,'toolResult');assert.deepEqual(messages[index],{kind:'developer',text:'remaining 0'});assert.deepEqual(messages[index+1],{kind:'developer',text:'prepare'});assert.deepEqual(messages[index+2],{kind:'user',content:[{kind:'text',text:'steer'}],sourceItemId:uuid(h.next)});validate(messages);
 for(const bad of [early,uuid(0)])assert.throws(()=>reconstructHistoryWithDeveloperFragments(h.projection,new Map(),new Map(),new Map([[bad,['unplaced']]]),null),invalidOrder);
});
