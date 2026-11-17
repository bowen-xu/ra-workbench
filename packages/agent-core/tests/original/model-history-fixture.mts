// Original History fixture from tests/model_history.rs at c54f796.
import {AgentEvent,ConversationProjection} from '@research-assistant/agent-core/protocol';
import type {EventPayload,ItemKind,ModelIdentity,TurnOutcome} from '@research-assistant/agent-core/protocol';
import {validateModelRequest} from '@research-assistant/agent-core/model';
import type {ModelMessage} from '@research-assistant/agent-core/model';
export const uuid=(value:number|bigint)=>{const h=BigInt(value).toString(16).padStart(32,'0');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);};
export function model():ModelIdentity{return{providerId:'fixture',modelId:'fixture',revision:null};}
export class History{
 readonly projection=new ConversationProjection(uuid(1));turn=uuid(0);next=10;
 emit(payload:EventPayload):void{this.projection.apply(AgentEvent.new(uuid(1),this.projection.seq()+1n,1n,uuid(2),payload));}
 begin():void{this.turn=uuid(++this.next);this.emit({type:'turnStarted',taskKind:'regular',turnId:this.turn,contextSnapshotId:uuid(3),model:model()});}
 item(kind:ItemKind,text:string,complete:boolean):void{const itemId=uuid(++this.next);this.emit({type:'itemStarted',turnId:this.turn,itemId,kind});if(text!=='')this.emit({type:'textDelta',turnId:this.turn,itemId,text});if(complete)this.emit({type:'itemCompleted',turnId:this.turn,itemId});}
 end(outcome:TurnOutcome):void{this.emit({type:'turnFinished',turnId:this.turn,outcome});}
 call(id:number):void{this.item({type:'toolCall',callId:uuid(id),name:'read',providerCallId:'provider-'+id,namespace:null},'{}',true);}
 result(id:number):void{this.item({type:'toolResult',callId:uuid(id),isError:false},'evidence',true);}
}
export function validate(messages:readonly ModelMessage[]):void{validateModelRequest({capturedHistory:null,requestId:uuid(9),model:model(),messages,tools:[],maxOutputTokens:100,parallelToolCalls:false,reasoningEffort:null},{vision:false,tools:true,parallelTools:true,reasoningEfforts:[]});}
export function textOf(message:ModelMessage|undefined):string|null{return message?.kind==='user'||message?.kind==='assistant'?message.content.flatMap(part=>part.kind==='text'?[part.text]:[]).join(''):message?.kind==='canonicalOutput'&&message.item.normalized?.type==='message'?message.item.normalized.text:null;}
