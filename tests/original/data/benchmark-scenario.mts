/** Original benchmark/scenario.rs: deterministic synthetic facts, never user data. */
import {AgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';
import {JournalCommand} from '../../../services/core/src/data-interface/journal.mts';
import {parse,stringify,v5} from '../../../services/core/src/runtime/uuid.mts';
export type Mode='legacy_normal'|'legacy_full'|'auto_process'|'auto_device';
export const modes=():Mode[]=>['legacy_normal','auto_process','legacy_full','auto_device'];
export const logged=(mode:Mode):boolean=>mode==='auto_process'||mode==='auto_device';
export function options(mode:Mode){return{durability:mode==='legacy_full'||mode==='auto_device'?'device' as const:'process' as const};}
export type Shape='short'|'fine_low_compression'|'long_history'|'multi_tools'|'large_tool_result'|'eight_conversations';
export const shapes=():Shape[]=>['short','fine_low_compression','long_history','multi_tools','large_tool_result','eight_conversations'];
export interface Job{mode:Mode;shape:Shape;query_every:number|null;fragments:number;fragment_bytes:number;}
export class Mutation{
 constructor(readonly conversation:string,readonly expected:bigint,readonly batch:string,readonly event:AgentEvent){}
 command(){return JournalCommand.new(this.conversation,this.batch,this.expected,[this.event],null,1790000000000n);}
}
export interface Dataset{conversations:string[];setup:Mutation[];measured:Mutation[];}
export function uuid(value:bigint|number):string{const bytes=new Uint8Array(16);let rest=BigInt(value);for(let i=15;i>=0;i--){bytes[i]=Number(rest&255n);rest>>=8n;}return stringify(bytes);}
class Builder{
 events:Mutation[]=[];seq=0n;
 constructor(readonly conversation:string){}
 push(payload:EventPayload):void{const seq=this.seq+1n,bytes=Buffer.alloc(8);bytes.writeBigUInt64LE(seq);this.events.push(new Mutation(this.conversation,this.seq,v5(bytes,parse(this.conversation)),AgentEvent.new(this.conversation,seq,seq,uuid(42),payload)));this.seq=seq;}
 turn(number:bigint,parts:string[],tools:number,resultBytes:number):void{
  const turn=uuid(number*100n+1n),model={providerId:'fixture',modelId:'synthetic',revision:null};
  this.push({type:'turnStarted',turnId:turn,contextSnapshotId:uuid(number*100n+2n),model,taskKind:'regular'});
  this.push({type:'phaseChanged',turnId:turn,phase:'runningModel'});
  for(let round=0;round<=tools;round++){
   const attempt=uuid(number*100n+10n+BigInt(round)),item=uuid(number*100n+30n+BigInt(round));
   this.push({type:'modelRequestStarted',turnId:turn,attemptId:attempt,model});
   this.push({type:'modelResponseStarted',turnId:turn,attemptId:attempt,responseId:`synthetic-${number}-${round}`,model});
   const itemKind=round<tools?{type:'toolCall' as const,callId:item,name:'synthetic_read',providerCallId:`call-${number}-${round}`,namespace:null}:{type:'assistantMessage' as const};
   let body:string;
   if(round<tools)body=`{"index":${round}}`;
   else{this.push({type:'itemStarted',turnId:turn,itemId:item,kind:itemKind});for(const part of parts)this.push({type:'textDelta',turnId:turn,itemId:item,text:part});body=parts.join('');}
   this.push({type:'itemAccepted',turnId:turn,itemId:item,kind:itemKind,text:body,phase:round===tools?'finalAnswer':null,source:{attemptId:attempt,ordinal:0n,providerItemId:`item-${number}-${round}`,providerDataJson:'{"synthetic":true}'}});
   this.push({type:'modelRequestFinished',turnId:turn,attemptId:attempt,inputTokens:128n,outputTokens:64n});
   if(round<tools){this.push({type:'phaseChanged',turnId:turn,phase:'runningTools'});this.push({type:'itemAccepted',turnId:turn,itemId:uuid(number*100n+50n+BigInt(round)),kind:{type:'toolResult',callId:item,isError:false},text:noise(number+BigInt(round),resultBytes),phase:null,source:null});this.push({type:'phaseChanged',turnId:turn,phase:'runningModel'});}
  }
  this.push({type:'turnFinished',turnId:turn,outcome:'completed'});
 }
}
/** All arithmetic wraps at u64, including the first add and every shift. */
export function noise(seed:bigint|number,bytes:number):string{let value=BigInt.asUintN(64,BigInt(seed)+0x9e3779b97f4a7c15n),result='';for(let i=0;i<bytes;i++){value=BigInt.asUintN(64,value^(value<<13n));value=BigInt.asUintN(64,value^(value>>7n));value=BigInt.asUintN(64,value^(value<<17n));result+=String.fromCharCode(33+Number(value%94n));}return result;}
export function dataset(job:Job):Dataset{
 const count=job.shape==='eight_conversations'?8:1,setup:Mutation[]=[],streams:Mutation[][]=[],conversations:string[]=[];
 for(let index=0;index<count;index++){
  const conversation=uuid(1000+index);conversations.push(conversation);const builder=new Builder(conversation);
  if(job.shape==='long_history')for(let old=1;old<=32;old++)builder.turn(BigInt(old),[noise(old,8192)],0,0);
  setup.push(...builder.events);builder.events=[];
  const fragments=job.shape==='short'?16:Math.ceil(job.fragments/count),bytes=job.shape==='short'?64:job.fragment_bytes;
  const parts=Array.from({length:fragments},(_,part)=>noise(1000000+index*4096+part,bytes));
  builder.turn(BigInt(100+index),parts,job.shape==='multi_tools'?4:job.shape==='large_tool_result'?1:0,job.shape==='large_tool_result'?1024*1024:4096);streams.push(builder.events);
 }
 const measured:Mutation[]=[];for(let index=0;;index++){const before=measured.length;for(const stream of streams)if(index<stream.length)measured.push(stream[index]);if(measured.length===before)break;}
 return{conversations,setup,measured};
}
