// Original native_item_history.rs fixtures at Workbench c54f796.
import {ResponseAssembler} from '@research-assistant/agent-core/model';
import type {ModelOutputItem,CompletedModelItem,ModelStreamEvent,ModelMessage,ModelRequest,ModelCapabilities} from '@research-assistant/agent-core/model';
import {NativeItemData} from '@research-assistant/agent-core/protocol';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import {uuid} from './model-history-fixture.mts';
export {uuid};
export function model():ModelIdentity{return{providerId:'fixture',modelId:'native',revision:'v1'};}
export function native(kind:string,id:string):NonNullable<CompletedModelItem['native']>{
 return{...NativeItemData.new('responses',model(),kind,{item:{type:kind,encrypted_content:'opaque-signature'}}).toWire(),account_scope:uuid(8),item_id:id,response_id:'response'};
}
export function complete(normalized:ModelOutputItem|null,native:CompletedModelItem['native']):CompletedModelItem{return{canonicalItemId:null,normalized,native};}
export function done(item:CompletedModelItem):ModelStreamEvent{return{kind:'outputItemDone',item};}
export function assembler():ResponseAssembler{const value=new ResponseAssembler({textBytes:65536n,argumentBytes:65536n,toolCalls:8n}).withRequestedModel(model());value.push({kind:'startedWithoutModel',responseId:'response'});return value;}
export function request(messages:readonly ModelMessage[]=[{kind:'user',content:[{kind:'text',text:'question'}],sourceItemId:uuid(10)}]):ModelRequest{return{requestId:uuid(1),model:model(),messages,tools:[],maxOutputTokens:100,parallelToolCalls:false,reasoningEffort:null,capturedHistory:{conversationId:uuid(2),throughSeq:8n,afterSeq:4n,turns:[{turnId:uuid(3),userItemIds:[uuid(10)]}]}};}
export function capabilities():ModelCapabilities{return{vision:false,tools:true,parallelTools:false,reasoningEfforts:[]};}
