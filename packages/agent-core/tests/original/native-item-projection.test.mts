// Original native_item_history/projection.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ConversationProjection,AgentEvent,NativeItemData} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {reconstructHistory,reconstructHistoryAfterCheckpoint} from '@research-assistant/agent-core/model';
import {materializeForkHistory,ConversationExport,ConversationExportSerde} from '@research-assistant/agent-core/conversation';
import {model,native,uuid} from './native-item-fixture.mts';
const emit=(history:ConversationProjection,events:AgentEvent[],payload:EventPayload)=>{const event=AgentEvent.new(history.conversationId(),history.seq()+1n,0n,uuid(900),payload);history.apply(event);events.push(event);};
function turn(history:ConversationProjection,events:AgentEvent[],number:number):bigint{
 const turnId=uuid(number),attemptId=uuid(number+1),user=uuid(number+2);
 for(const payload of [{type:'turnStarted',turnId,contextSnapshotId:uuid(number+3),model:model(),taskKind:'regular'},{type:'itemStarted',turnId,itemId:user,kind:{type:'userMessage'}},{type:'textDelta',turnId,itemId:user,text:'user '+number},{type:'itemCompleted',turnId,itemId:user}] as const)emit(history,events,payload);
 const cutoff=history.seq();emit(history,events,{type:'phaseChanged',turnId,phase:'runningModel'});emit(history,events,{type:'modelRequestStarted',turnId,attemptId,model:model()});emit(history,events,{type:'modelResponseStarted',turnId,attemptId,responseId:'response',model:null});
 for(const [ordinal,kind,text,provider] of [[0,{type:'providerNative',itemType:'reasoning'},'','r'],[1,{type:'assistantMessage'},'answer','m']] as const)emit(history,events,{type:'itemAccepted',turnId,itemId:uuid(number+4+ordinal),kind,text,phase:null,source:{attemptId,ordinal,providerItemId:provider,providerDataJson:NativeItemData.fromWire(native(ordinal===0?'reasoning':'message',provider)).toJson()}});
 emit(history,events,{type:'modelRequestFinished',turnId,attemptId,inputTokens:null,outputTokens:null});emit(history,events,{type:'turnFinished',turnId,outcome:'completed'});return cutoff;
}
test('fork_rollback_and_context_tail_retain_native_facts_and_local_handles',()=>{
 const parent=uuid(1),history=new ConversationProjection(parent),events:AgentEvent[]=[],firstCutoff=turn(history,events,100),firstMessages=reconstructHistory(history),secondCutoff=turn(history,events,200),tail=reconstructHistoryAfterCheckpoint(history,new Map(),new Map(),secondCutoff);assert.equal(tail.length,2);const nativeItem=tail[0];assert.equal(nativeItem?.kind,'canonicalOutput');if(nativeItem?.kind!=='canonicalOutput')throw new Error('original native fact');assert.equal(nativeItem.item.canonicalItemId,uuid(204));assert.equal(nativeItem.item.normalized,null);assert.equal((nativeItem.item.native?.data as {item:{encrypted_content:string}}).item.encrypted_content,'opaque-signature');
 const child=uuid(2),inherited=materializeForkHistory({child_id:child,parent_id:parent,through_turn_id:uuid(100),binding:{kind:'note',resourceId:'fixture'}},events),fork=new ConversationProjection(child);for(const event of inherited)fork.apply(event);assert.deepEqual(reconstructHistory(fork),firstMessages);assert.equal(reconstructHistoryAfterCheckpoint(fork,new Map(),new Map(),firstCutoff).length,2);
 emit(history,events,{type:'conversationRolledBack',turnId:uuid(200),userTurns:1});assert.deepEqual(reconstructHistory(history),firstMessages);const exported=ConversationExport.fromProjection({internal:false,id:parent,title:'fixture',archived:false,durable_count:history.seq(),created_at:'now',updated_at:'now'},history),text=new TextDecoder().decode(ConversationExportSerde.encode(exported));assert.ok(text.includes('providerNative'));assert.ok(!text.includes('opaque-signature'));assert.ok(!text.includes('encrypted_content'));
 const reopened=new ConversationProjection(parent);for(const event of events)reopened.apply(event);assert.ok(reopened.equals(history));
});
