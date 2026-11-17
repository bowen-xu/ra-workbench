// Original core/ai/paper_reading_shared_transport.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import type {ModelTransport,ModelRequest} from '@research-assistant/agent-core/model';
import {RunError,TurnRunner} from '@research-assistant/agent-core/runner';
import type {ToolExecutor} from '@research-assistant/agent-core/runner';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import type {AgentSessionService} from '../agent/service.mts';
import {AgentCancellation,runCancellableTurn} from '../agent/cancellation.mts';
import type {PreparedAgentModel} from '../agent/model.mts';
import type {ProviderInput,VisionGenerationResponse} from './generation-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {AiError} from './error.mts';
import {callPreparedModel,mapModelError} from './paper-reading-shared-transport/prepared.mts';
export {callPreparedText,mapModelError,providerMessages} from './paper-reading-shared-transport/prepared.mts';
export {callPreparedTextSubmission,callPreparedVisionSubmission} from './paper-reading-shared-transport/submissions.mts';
export const MAX_MODEL_INPUT_BYTES=32*1024*1024;
export interface VisionStreamSink{defaultAssistantMessageId():string;emitAssistant(status:string,messageId:string,delta:string|null,accumulated:string):void;emit(status:string,messageId:string|null,delta:string|null,accumulated:string):void;hasAssistantMessage():boolean}
export interface DurableProjection{service:AgentSessionService;conversationId:string;requestId:string}
export interface VisionRunOptions{streamSink:VisionStreamSink|null;cancellation:CancellationSignal|null;durable:DurableProjection|null;turnId:string|null;agentCancellation:AgentCancellation|null;toolExecutor:ToolExecutor|null;toolDefinitions:readonly import('@research-assistant/agent-core/model').ToolDefinition[]}
export class ProjectionSink {
  private accumulated='';constructor(private readonly streamSink:VisionStreamSink|null,private readonly durable:DurableProjection|null){}
  async emit(payload:EventPayload):Promise<void>{if(this.streamSink&&'TextDelta' in payload){this.accumulated+=payload.TextDelta.text;this.streamSink.emitAssistant('delta',this.streamSink.defaultAssistantMessageId(),payload.TextDelta.text,this.accumulated);}if(this.durable){try{await this.durable.service.commitPayload(this.durable.conversationId,this.durable.requestId,payload);}catch{throw new RunError('EventSink');}}}
}
export async function consumeVisionStream(transport:ModelTransport,request:ModelRequest,streamSink:VisionStreamSink|null,cancellation:AgentCancellation|null,transportName:string,durable:DurableProjection|null,turnId:string|null,tools:ToolExecutor):Promise<VisionGenerationResponse>{
  const sink=new ProjectionSink(streamSink,durable),hasTools=request.tools.length>0,limits={modelCalls:hasTools?16:3,toolCalls:hasTools?64:1,outputBytes:8*1024*1024,toolOutputBytes:hasTools?2*1024*1024:1,response:{textBytes:8*1024*1024,argumentBytes:hasTools?256*1024:1,toolCalls:hasTools?64:1}};let result;try{result=await runCancellableTurn(new TurnRunner(transport,tools,sink,{nextId:randomUUID},limits),turnId??request.requestId,request,cancellation??new AgentCancellation());}catch(cause){throw mapRunError(cause as RunError);}
  const sum=(key:'inputTokens'|'outputTokens')=>{let total=0n;for(const response of result.responses){const value=response.usage[key];if(value===null)return null;total+=value;if(total>9223372036854775807n)return null;}return total;},inputTokens=sum('inputTokens'),outputTokens=sum('outputTokens'),response=result.responses.at(-1);if(!response)throw new AiError('Provider','invalid_response');const content=response.text;if(!hasTools&&content.trim()==='')throw new AiError('Provider','invalid_response');if(streamSink){if(streamSink.hasAssistantMessage())streamSink.emit('completed',null,null,content);else streamSink.emitAssistant('completed',streamSink.defaultAssistantMessageId(),content,content);}return {content,inputTokens,outputTokens,contextWindowTokens:null,contextWindowSource:null,rawResponse:{transport:transportName,requestId:request.requestId,content,inputTokens,outputTokens}};
}
export function mapRunError(error:RunError):AiError{switch(error.code){case 'ToolOutcomeUnknown':return new AiError('Provider','tool_outcome_unknown');case 'HostFinalizationFailed':return new AiError('Provider','host_finalization_failed');case 'ToolOutcomeUnknownDiagnostic':case 'EventSinkDiagnostic':return new AiError('ToolOutcomeDiagnostic',error.detail);case 'ToolNotFound':return new AiError('Provider','tool_not_found');case 'Model':return mapModelError(error.modelError!);default:return new AiError('Provider','invalid_response');}}
export function callPreparedVision(prepared:PreparedAgentModel,input:ProviderInput,jsonResponse:boolean,streamSink:VisionStreamSink|null,cancellation:CancellationSignal|null){return callPreparedModel(prepared,input,jsonResponse,8000,true,{streamSink,cancellation,durable:null,turnId:null,agentCancellation:null,toolExecutor:null,toolDefinitions:[]});}
