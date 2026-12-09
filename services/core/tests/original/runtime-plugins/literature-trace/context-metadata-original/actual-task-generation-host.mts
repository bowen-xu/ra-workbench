import {originalSql} from "../../../sqlite-hooks.mts";
/** Complete original task_generation_host.rs: real Core execution with the original synthetic wire. */
import assert from 'node:assert/strict';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {AiEvidenceBundle} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ModelCapabilities} from '@research-assistant/agent-core/model';
import type {AppStore} from '../../../../../src/storage/app-store.mts';
import type {JsonCredentialStore} from '../../../../../src/ai/credential.mts';
import {CancellationSignal} from '../../../../../src/ai/provider/cancellation.mts';
import {AiError} from '../../../../../src/ai/error.mts';
import type {LlmModelSelection} from '../../../../../src/ai/reading-contracts.mts';
import type {OverviewHost} from '../../../../../src/ai/overview-execution.mts';
import {hashText,validateEvidenceBundle,type AiRun,type GenerationMessage,type GenerationResponse,type ProviderUsage} from '../../../../../src/ai/generation-support.mts';
import {providerMessagesInput,callPreparedText,callPreparedTextSubmission,callPreparedVision,callPreparedVisionSubmission} from '../../../../../src/ai/shared-responses.mts';
import {failTaskStage} from '../../../../../src/ai/run-tasks.mts';
import type {AgentModelResolver, PreparedAgentModel} from '../../../../../src/agent/model.mts';
import type {ProviderInput} from '../../../../../src/ai/generation-contracts.mts';
class ModelExecution {
  constructor(private readonly store: AppStore, private readonly models: AgentModelResolver, private readonly sessions: AgentSessionService | null) {}
  async prepareModel(selection: LlmModelSelection): Promise<PreparedAgentModel> {try {return await this.models.prepare('Review', {providerId: selection.providerId, modelId: selection.modelId, reasoningEffort: selection.reasoningEffort, serviceTier: null});} catch {throw new AiError('Provider', 'invalid_request');}}
  async execute(model: PreparedAgentModel, input: ProviderInput, shared: readonly [string, string] | null, cancellation: CancellationSignal | null) {const hasImages = input.messages.some(message => message.images.length > 0); let response; if (this.sessions && shared) response = await (hasImages ? callPreparedVisionSubmission : callPreparedTextSubmission)(this.store.clone(), this.sessions, model, input, shared[0], shared[1], cancellation ?? new CancellationSignal()); else if (hasImages) response = await callPreparedVision(model, input, true, null, cancellation); else response = await callPreparedText(model, input, true, 8000, cancellation); return {content: response.content, inputTokens: response.inputTokens, outputTokens: response.outputTokens};}
}
import {resolverForPreview,preparedForPreview} from '../../../../../src/ai/agent-configuration/preview.mts';
import {AgentSessionService} from '../../../../../src/agent/service.mts';
import type {PreviewResponsesWire} from '../../../../../src/agent/model/responses-transport.mts';
import {Notify} from '../../../agent/cancellation-source-child-original/notify.mts';
import {GenerationAccess} from './actual-generation-access.mts';
import {Fixture,must,object,array,string,parseUuid,withDb} from './actual-matrix-fixture.mts';
export {Notify};
const json=(value:JsonValue)=>Buffer.from(encodeJsonValue(value)).toString('utf8');
export class Wire implements PreviewResponsesWire {
  status=200;calls=0;pause:readonly[Notify,Notify]|null=null;
  constructor(public payload:JsonValue){}
  async respond(request:Request):Promise<Response>{
    const body=object(decodeJsonValue(new Uint8Array(await request.arrayBuffer()))),payload=structuredClone(this.payload),serialized=json(body);
    assert.ok(serialized.includes(string(object(payload).kind)));assert.ok(serialized.includes('Research question.'));assert.ok(serialized.includes('Do not invoke any tool.'));assert.ok(array(body.tools).length>0);this.calls++;
    const status=this.status,pause=this.pause;this.pause=null;if(pause){pause[0].notifyOne();await pause[1].notified();}
    if(status!==200)return new Response('synthetic private provider failure',{status});
    const item={id:'suggestion-final',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:json(payload)}]};
    const events:JsonValue[]=[{type:'response.created',response:{id:'suggestions',model:'gpt-5.6-terra'}},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'suggestions',model:'gpt-5.6-terra',status:'completed',output:[item],usage:{input_tokens:11,output_tokens:7}}}];
    return new Response(events.map(event=>'data: '+json(event)+'\n\n').join(''),{status:200,headers:{'content-type':'text/event-stream'}});
  }
}
export class Host implements OverviewHost<LlmModelSelection> {
  pageCommitUnknown=false;
  private constructor(readonly run:AiRun,private readonly store:AppStore,private readonly execution:ModelExecution,private readonly signal:CancellationSignal,private readonly sessions:AgentSessionService){}
  static async create(f:Fixture,_credentials:JsonCredentialStore,run:AiRun,signal:CancellationSignal,payload:JsonValue){
    const wire=new Wire(payload),models=resolverForPreview(f.store,async(host,selection)=>{assert.equal(host,'Review');const selected=must(selection);assert.deepEqual([selected.providerId,selected.modelId],['openai','gpt-5.6-terra']);const identity:ModelIdentity={providerId:selected.providerId,modelId:selected.modelId,revision:null},capabilities:ModelCapabilities={vision:false,tools:false,parallelTools:false,reasoningEfforts:[]};return preparedForPreview(identity,null,null,capabilities,wire,'00000000-0000-0000-0000-000000000517');});
    const sessions=await AgentSessionService.fromAppStore(f.store),execution=new ModelExecution(f.store.clone(),models,sessions);return[new Host(run,f.store.clone(),execution,signal,sessions),wire]as const;
  }
  async [Symbol.asyncDispose]():Promise<void>{await this.sessions.shutdown();}
  private data<T>(call:(access:GenerationAccess)=>Promise<T>):Promise<T>{return this.store.clone().blocking(async store=>{await using db=await store.connection();return call(new GenerationAccess(db));});}
  terminalFailure(error:AiError){const run=this.run.id,status=error.code()==='canceled'?'canceled':'failed',code=error.code(),message=error.message;return this.data(data=>data.finish(run,status,code,message,null));}
  async resolveStage(){const started=process.hrtime.bigint(),stage=await this.begin('resolving_scope',this.run.scopeHash),raced=await this.signal.race({async run(){},async[Symbol.asyncDispose](){}});if(!raced.ok){const error=new AiError('Canceled');await this.fail(stage,error,started);throw error;}const hash=hashText(this.run.scopeHash+':resolving_scope');await this.complete(stage,hash,started);return hash;}
  begin(kind:string,input:string|null){return this.data(data=>data.begin(this.run.id,kind,input));}
  complete(stage:string,output:string|null,started:bigint){return this.data(data=>data.complete(stage,{outputHash:output,inputTokens:null,outputTokens:null,durationMs:(process.hrtime.bigint()-started)/1_000_000n}));}
  fail(stage:string,error:AiError,started:bigint){return failTaskStage(this.store,stage,error,started);}
  progress():void{}
  async validateEvidence(run:AiRun,bundle:AiEvidenceBundle){if(['reference_extraction','matrix_synthesis'].includes(run.taskKind)){const binding=must(this.store.nativeNoteTrace());return binding.service.validateResearchEvidence(binding.packageKey,run,bundle);}validateEvidenceBundle(bundle,null);}
  async messages(run:AiRun,bundle:AiEvidenceBundle){const binding=must(this.store.nativeNoteTrace());return ['reference_extraction','matrix_synthesis'].includes(run.taskKind)?binding.service.researchMessages(binding.packageKey,run,bundle):binding.service.suggestionMessages(binding.packageKey,run,bundle);}
  async resolveBundle(run:AiRun){if(this.pageCommitUnknown){this.pageCommitUnknown=false;await withDb(this.store,db=>originalSql(db).commitHook(()=>true));}const binding=must(this.store.nativeNoteTrace());if(run.taskKind==='matrix_synthesis')return binding.service.persistMatrixTaskEvidence(this.store.clone(),binding.packageKey,run.id);if(run.taskKind==='reference_extraction')return binding.service.persistSelectionTaskEvidence(this.store.clone(),binding.packageKey,run.id);return binding.service.persistPageTaskEvidence(this.store.clone(),binding.packageKey,run.id);}
  async prepareModel():Promise<LlmModelSelection>{return{providerId:this.run.providerId,modelId:this.run.modelId,reasoningEffort:this.run.reasoningEffort};}
  async generate(model:LlmModelSelection,hash:string|null,messages:readonly GenerationMessage[]):Promise<GenerationResponse>{const started=process.hrtime.bigint(),stage=await this.begin('generating',hash),prepared=await this.execution.prepareModel(model);let response;try{response=await this.execution.execute(prepared,providerMessagesInput(messages),[parseUuid(must(this.run.sharedConversationId)),parseUuid(must(this.run.sharedRequestId))],this.signal);}catch(error){assert.ok(error instanceof AiError);await this.fail(stage,error,started);throw error;}await this.complete(stage,hashText(response.content),started);return{modelId:model.modelId,content:response.content,usage:{inputTokens:response.inputTokens===null?null:BigInt(response.inputTokens),outputTokens:response.outputTokens===null?null:BigInt(response.outputTokens),cacheHitTokens:null,cacheMissTokens:null}};}
  async persistCandidate(run:string,bundle:AiEvidenceBundle,content:string,_retry:boolean){const binding=must(this.store.nativeNoteTrace()),candidate=await binding.service.saveAnalysisCandidate(this.store.clone(),binding.packageKey,run,bundle,content);return candidate.payloadHash();}
  finish(usage:ProviderUsage){const run=this.run.id,values:readonly[bigint,bigint,bigint,bigint]=[usage.inputTokens??0n,usage.outputTokens??0n,0n,0n];return this.data(data=>data.finish(run,'needs_review',null,null,values));}
}
