// Original cancellation/tests.rs transport, stream, event sink, limits and finalization probes.
import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {setImmediate as yieldNow} from 'node:timers/promises';
import {ModelTransport,ModelError,type ModelStream,type ModelRequest,type ModelStreamEvent,type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor,RunError,TurnRunner,type ToolOutput,type RunLimits,type TurnEventSink} from '@research-assistant/agent-core/runner';
import type {EventPayload} from '@research-assistant/agent-core/protocol';import {Notify} from './notify.mts';
export {Notify,ToolExecutor,TurnRunner,RunError,ModelError,yieldNow};export {timeout,temporary} from '../process-original/fixture.mts';
export class Count{value=0;}
export async function pending(signal?:AbortSignal):Promise<never>{return new Promise((_,reject)=>{const abort=()=>{signal?.removeEventListener('abort',abort);reject(new ModelError('Canceled'));};if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});}
export class Transport extends ModelTransport{
  constructor(readonly entered:Notify,readonly drops:Count,readonly waitAtStart:boolean){super();}
  override toolOutputPolicy(){return{kind:'tokens',limit:137n} as const;}
  override async prepareContextPolicy(signal?:AbortSignal){this.entered.notifyOne();try{await pending(signal);}finally{this.drops.value++;}}
  capabilities(){return{vision:false,tools:false,parallelTools:false,reasoningEfforts:[]};}
  async start(_request:ModelRequest,signal?:AbortSignal):Promise<ModelStream>{if(this.waitAtStart){this.entered.notifyOne();try{await pending(signal);}finally{this.drops.value++;}}return new Stream(this.entered,this.drops);}
}
export class Stream implements ModelStream{
  private dropped=false;constructor(readonly entered:Notify,readonly drops:Count){}
  async next(signal?:AbortSignal):Promise<ModelStreamEvent|null>{this.entered.notifyOne();return pending(signal);}
  async [Symbol.asyncDispose](){if(!this.dropped){this.dropped=true;this.drops.value++;}}
}
class CompletedStream implements ModelStream{
  constructor(readonly events:ModelStreamEvent[]){}async next(){return this.events.shift()??null;}async [Symbol.asyncDispose](){}
}
export class CompletedTransport extends ModelTransport{
  capabilities(){return{vision:false,tools:false,parallelTools:false,reasoningEfforts:[]};}
  async start(request:ModelRequest):Promise<ModelStream>{return new CompletedStream([{kind:'started',responseId:'completed',actualModel:request.model},{kind:'textDelta',text:'answer'},{kind:'completed',reason:'stop',endTurn:null}]);}
}
export class Tools extends ToolExecutor{validate(_call:ToolCall):void{assert.fail('not requested');}async authorizeAndExecute(_call:ToolCall):Promise<ToolOutput>{assert.fail('not requested');}}
export class FinalizationProbe extends ToolExecutor{
  finished=0;constructor(readonly entered:Notify,readonly release:Notify,readonly returnCall:boolean,readonly fail:boolean){super();}
  validate(_call:ToolCall):void{assert.fail('canceled finalization must not dispatch');}async authorizeAndExecute(_call:ToolCall):Promise<ToolOutput>{assert.fail('canceled finalization must not dispatch');}
  override async finalizationCall(){this.entered.notifyOne();await this.release.notified();this.finished++;if(this.fail)throw new RunError('ToolOutcomeUnknown');return this.returnCall?call('finalize','finalize'):null;}
}
export class ReceiptTools extends Tools{committed=0;override async resultCommitted(_call:ToolCall){await yieldNow();this.committed++;}}
export class Sink implements TurnEventSink{
  readonly events:EventPayload[]=[];constructor(readonly gate:readonly[Notify,Notify]|null=null){}
  async emit(event:EventPayload){if(event.type==='modelRequestStarted'&&this.gate){this.gate[0].notifyOne();await this.gate[1].notified();}this.events.push(event);}
}
export const ids={nextId:()=>randomUUID()};
export const request=():ModelRequest=>({capturedHistory:null,requestId:randomUUID(),model:{providerId:'fixture',modelId:'test',revision:null},messages:[{kind:'user',content:[],sourceItemId:null}],tools:[],maxOutputTokens:20,parallelToolCalls:false,reasoningEffort:null});
export const limits=():RunLimits=>({model_calls:null,tool_calls:null,output_bytes:null,tool_output_bytes:100n,response:{textBytes:100n,argumentBytes:100n,toolCalls:1n}});
export const call=(name:string,id='call'):ToolCall=>({namespace:null,rawArgumentsJson:null,callId:id,name,arguments:{}});
export function assertCanceled(sink:Sink){assert.equal(sink.events.filter(event=>event.type==='turnFinished'&&event.outcome==='canceled').length,1);const last=sink.events.at(-1);assert.ok(last?.type==='turnFinished'&&last.outcome==='canceled');}
export const canceledModel=(error:unknown)=>error instanceof ModelError&&error.code==='Canceled';
export const canceledRun=(error:unknown)=>error instanceof RunError&&error.code==='Model'&&error.modelError instanceof ModelError&&error.modelError.code==='Canceled';
// Rust poll_fn + yield_now observation: observe settlement once, without manufacturing a result.
export async function assertPending<T>(operation:Promise<T>){let settled=false;void operation.then(()=>{settled=true;},()=>{settled=true;});await yieldNow();assert.ok(!settled,'owner operation must remain pending');}
