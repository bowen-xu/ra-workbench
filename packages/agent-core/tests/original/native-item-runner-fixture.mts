// Original caller-owned native_item_history/runner.rs test adapters, c54f796.
import assert from 'node:assert/strict';
import {ModelTransport,ModelError} from '@research-assistant/agent-core/model';
import type {ModelStreamEvent,ModelStream,ModelRequest,ToolCall} from '@research-assistant/agent-core/model';
import {TurnRunner,RunError,ToolExecutor} from '@research-assistant/agent-core/runner';
import type {RunLimits,ToolOutput,TurnEventSink,RunIdSource} from '@research-assistant/agent-core/runner';
import {AgentEvent,ConversationProjection} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {native,complete,done,model,uuid} from './native-item-fixture.mts';
export {native,complete,done,model,uuid,TurnRunner,RunError,ModelError};
export interface State{history:ConversationProjection;events:AgentEvent[]}
export class Sink implements TurnEventSink{
 constructor(readonly state:State){}
 async emit(payload:EventPayload):Promise<void>{try{const event=AgentEvent.new(this.state.history.conversationId(),this.state.history.seq()+1n,0n,uuid(4),payload);this.state.history.apply(event);this.state.events.push(event);}catch{throw new RunError('EventSink');}}
}
class Stream implements ModelStream{
 constructor(readonly queue:(ModelStreamEvent|ModelError)[]){}
 async next():Promise<ModelStreamEvent|null>{const value=this.queue.shift();if(value instanceof ModelError)throw value;return value??null;}
 async [Symbol.asyncDispose]():Promise<void>{this.queue.length=0;}
}
export class Transport extends ModelTransport{
 readonly requests:ModelRequest[]=[];
 constructor(readonly streams:(ModelStreamEvent|ModelError)[][]){super();}
 capabilities(){return{vision:false,tools:true,parallelTools:false,reasoningEfforts:[]};}
 async start(request:ModelRequest):Promise<ModelStream>{this.requests.push(structuredClone(request));const stream=this.streams.shift();if(stream===undefined)throw new ModelError('Unavailable');return new Stream(stream);}
}
export class Tools extends ToolExecutor{
 calls=0;
 constructor(readonly state:State){super();}
 validate(_call:ToolCall):void{}
 async authorizeAndExecute(_call:ToolCall):Promise<ToolOutput>{
  assert.ok([...this.state.history.turn(uuid(2))?.items.values()??[]].some(item=>item.kind.type==='toolCall'&&item.completed&&item.source?.providerDataJson!=null));this.calls+=1;return{content:'evidence',is_error:false};
 }
}
export class Ids implements RunIdSource{value=1000;nextId():string{return uuid(this.value++);}}
export function setup(streams:(ModelStreamEvent|ModelError)[][]){
 const history=new ConversationProjection(uuid(1)),state:State={history,events:[]},sink=new Sink(state);
 const payloads:EventPayload[]=[{type:'turnStarted',turnId:uuid(2),contextSnapshotId:uuid(3),model:model(),taskKind:'regular'},{type:'itemStarted',turnId:uuid(2),itemId:uuid(10),kind:{type:'userMessage'}},{type:'textDelta',turnId:uuid(2),itemId:uuid(10),text:'question'},{type:'itemCompleted',turnId:uuid(2),itemId:uuid(10)}];
 for(const payload of payloads){const event=AgentEvent.new(uuid(1),history.seq()+1n,0n,uuid(4),payload);history.apply(event);state.events.push(event);}
 const request:ModelRequest={requestId:uuid(4),model:model(),messages:[{kind:'user',content:[{kind:'text',text:'question'}],sourceItemId:uuid(10)}],tools:[{namespace:null,name:'read',description:'fixture read',parameters:{type:'object'}}],maxOutputTokens:1000,parallelToolCalls:false,reasoningEffort:null,capturedHistory:{conversationId:uuid(1),throughSeq:4n,afterSeq:0n,turns:[{turnId:uuid(2),userItemIds:[uuid(10)]}]}};
 return{transport:new Transport(streams),sink,tools:new Tools(state),ids:new Ids(),request};
}
export function limits():RunLimits{return{model_calls:3n,tool_calls:8n,output_bytes:65536n,tool_output_bytes:65536n,response:{textBytes:65536n,argumentBytes:65536n,toolCalls:8n}};}
export function start(responseId:string):ModelStreamEvent{return{kind:'startedWithoutModel',responseId};}
export function reasoning():ModelStreamEvent{return done(complete(null,native('reasoning','r')));}
export const run=(fixture:ReturnType<typeof setup>,budget=limits())=>new TurnRunner({transport:fixture.transport,tools:fixture.tools,sink:fixture.sink,ids:fixture.ids,limits:budget}).run(uuid(2),fixture.request);
