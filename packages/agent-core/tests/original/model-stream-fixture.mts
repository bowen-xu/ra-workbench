// Original model_stream.rs fixtures, source Workbench c54f796.
import {ResponseAssembler} from '@research-assistant/agent-core/model';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ModelCapabilities,ModelMessage,ModelRequest,ModelStreamEvent} from '@research-assistant/agent-core/model';
export function identity():ModelIdentity{return{providerId:'fixture',modelId:'model',revision:'1'};}
export function assembler():ResponseAssembler{const response=new ResponseAssembler({textBytes:64n,argumentBytes:128n,toolCalls:2n});response.push({kind:'started',responseId:'r1',actualModel:identity()});return response;}
export function call(response:ResponseAssembler,id:string):void{response.push({kind:'toolCallStarted',callId:id,name:'read'});}
export function delta(response:ResponseAssembler,id:string,text:string):void{response.push({kind:'toolArgumentsDelta',callId:id,delta:text});}
export function done(response:ResponseAssembler,id:string):void{response.push({kind:'toolCallCompleted',callId:id});}
export function request(messages:readonly ModelMessage[]):ModelRequest{return{capturedHistory:null,requestId:'00000000-0000-0000-0000-000000000001',model:identity(),messages,tools:[],maxOutputTokens:100,parallelToolCalls:false,reasoningEffort:null};}
export function capabilities():ModelCapabilities{return{vision:true,tools:true,parallelTools:true,reasoningEfforts:[]};}
export function canonical(callId:string,name:string,rawArgumentsJson:string):ModelStreamEvent{return{kind:'outputItemDone',item:{canonicalItemId:null,normalized:{type:'toolCall',callId,name,rawArgumentsJson,namespace:null},native:null}};}
export function message(response:ResponseAssembler,id:string,text:string):void{response.push({kind:'assistantMessageStarted',itemId:id,phase:'commentary'});response.push({kind:'assistantTextDelta',itemId:id,text});response.push({kind:'assistantMessageCompleted',itemId:id,phase:null});}
