// Original core/ai/paper_reading_shared_transport/workflow.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {AppStore} from '../../storage/app-store.mts';
import type {SubmissionInput,ContextText} from '@research-assistant/agent-core/submission';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import {CompletionProjectionV1Serde,type SubmissionScopeV1,type CompletionProjectionV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/submission';
import type {TaskPromptInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import type {AiOverviewProfileContext} from '../candidate-contracts.mts';
import type {NoteTraceBinding} from '../../runtime-plugins/literature-trace/binding.mts';
import {NativeHostError,NativeProfile} from '../../runtime-plugins/native/index.mts';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {observeStoredConfiguration} from '../../agent/context-session/configuration.mts';
import {AiError} from '../error.mts';
import type {DecisionOrigin} from '../structured-resource-validation.mts';
import type {PreparedPaperWorkflow,PaperTaskPrompt} from '../generation-hooks.mts';
import type {ProviderInput,VisionGenerationResponse} from '../generation-contracts.mts';
import {StructuredGenerationFacts,decorateSubmission,promptResource,requireWritableTarget} from '../structured-generation-support.mts';
interface Selection{runId:string;bundleId:string;taskKind:string;papers:string[];attachments:string[];profile:AiOverviewProfileContext|null;goal:string}
type PendingPrompt = {kind:'frozen';value:PaperTaskPrompt}|{kind:'render';value:TaskPromptInputV1};
export async function prepare(store:AppStore,conversation:string,request:string,frozen:SubmissionInput|null):Promise<PreparedPaperWorkflow|null>{
  const binding=store.nativeNoteTrace();
  if(!binding)return store.clone().blocking(local=>local.requireGenerationPolicySource().prepareSubmission(local,conversation,request,frozen));
  const selection=await capture(store,conversation,request);if(!selection)return null;
  let decision,origin:DecisionOrigin;
  try{[decision,origin]=await binding.service.analysisWorkflowDecision(binding.packageKey,{kind:'submissionScope',taskKind:selection.taskKind,paperIds:selection.papers,attachmentIds:selection.attachments});}catch(cause){throw technical(cause);}
  if(decision.kind!=='submissionScope')throw mismatch(origin);
  if('Err' in decision.result)throw rejected(decision.result.Err,origin);
  const scope=decision.result.Ok;
  const observed=frozen===null?await observeStoredConfiguration(store,conversation,true):undefined;
  const prepared=await store.clone().blocking(async local=>{
    await using db=await local.connection();const facts=new StructuredGenerationFacts(db.raw,local);
    if(!isDeepStrictEqual(await captureIn(facts,conversation,request),selection))throw changed(origin);
    const grants=frozen?[...frozen.context]:await facts.grants(scope.paperId,scope.attachmentIds,conversation,scope.kind,selection.bundleId,observed),target=await facts.target(scope.paperId,scope.kind),template=scope.kind==='portrait'?await facts.writableTemplate(scope.paperId,grants):null;
    let prompt:PendingPrompt;
    if(frozen)prompt={kind:'frozen',value:{text:frozen.text,userInput:frozen.userInput}};
    else{
      requireWritableTarget(grants,target.id);
      const [taskTemplate,readingContract]=await facts.promptTemplates();
      prompt={kind:'render',value:{taskTemplate,readingContract,sources:grants.flatMap(source=>{const resource=promptResource(source);return resource===null?[]:[{source,resource}];}),kind:scope.kind,profile:selection.profile,preferences:selection.goal}};
    }
    return {target:target.id,template,grants,prompt};
  });
  let prompt:PaperTaskPrompt;
  if(prepared.prompt.kind==='frozen')prompt=prepared.prompt.value;
  else{let result,origin;try{[result,origin]=await binding.service.renderAnalysisTaskPrompt(binding.packageKey,prepared.prompt.value);}catch(cause){throw technical(cause);}if('Err' in result)throw rejected(result.Err,origin);prompt=result.Ok;}
  return new Prepared(binding,scope,prepared.target,prepared.template,prepared.grants,prompt);
}
async function capture(store:AppStore,conversation:string,request:string):Promise<Selection|null>{await using db=await store.connection();return captureIn(new StructuredGenerationFacts(db.raw,store),conversation,request);}
async function captureIn(facts:StructuredGenerationFacts,conversation:string,request:string):Promise<Selection|null>{if(!await facts.present())return null;const run=await facts.run(conversation,request,['paper_overview','paper_profile_classification']);if(!run)return null;const [bundleId,bundle]=await facts.bundle(run.id);return {runId:run.id,bundleId,taskKind:run.taskKind,papers:bundle.items.map(item=>item.paperId),attachments:run.scopeItems.filter(item=>item.itemKind==='attachment').map(item=>item.objectId),profile:run.overviewProfile,goal:run.userGoal};}
class Prepared implements PreparedPaperWorkflow {
  constructor(private readonly binding:NoteTraceBinding,private readonly scope:SubmissionScopeV1,private readonly target:string,private readonly template:readonly[string,string]|null,private readonly context:readonly ContextText[],private readonly prompt:PaperTaskPrompt){}
  kind(){return this.scope.kind;}grants(){return this.context;}promptText(){return this.prompt.text;}promptUserInput():readonly UserInput[]{return this.prompt.userInput;}
  decorate(input:ProviderInput,submission:SubmissionInput):ProviderInput{return decorateSubmission(input,submission,this.scope.systemText);}
  async complete(store:AppStore,conversation:string,request:string,response:VisionGenerationResponse):Promise<VisionGenerationResponse>{const captured=await this.receipt(store,conversation,request);let inputCborBase64:string;try{inputCborBase64=encodePayload(captured,CompletionProjectionV1Serde);}catch{throw new AiError('TemporaryUnavailable');}let decision,origin;try{[decision,origin]=await this.binding.service.analysisWorkflowDecision(this.binding.packageKey,{kind:'completionProjection',inputCborBase64});}catch(cause){throw technical(cause);}if(decision.kind!=='completionProjection')throw mismatch(origin);const result=decision.result;if('Err' in result)throw rejected(result.Err,origin);if(!isDeepStrictEqual(await this.receipt(store,conversation,request),captured))throw changed(origin);return {...response,content:result.Ok};}
  private receipt(store:AppStore,conversation:string,request:string):Promise<CompletionProjectionV1>{return store.clone().blocking(async local=>{await using db=await local.connection();const [content,template]=await new StructuredGenerationFacts(db.raw,local).completionReceipt(this.target,this.template?.[0]??null,conversation,request);return {kind:this.scope.kind,content,template};});}
}
function technical(failure:unknown):AiError{if(!(failure instanceof NativeHostError))throw failure;return new AiError('NativeWorkflow',{code:'native_workflow_failed',failure});}
function rejected(error:unknown,origin:DecisionOrigin):AiError{const mapped=AiError.fromAnalysisWorkflow(error);return new AiError('NativeWorkflow',{code:mapped.code(),failure:identified(mapped.code(),String(mapped),origin)});}
function mismatch(origin:DecisionOrigin):AiError{return technical(identified('plugin_host_response_mismatch','论文共享任务的结果种类不匹配。',origin));}
function changed(origin:DecisionOrigin):AiError{return technical(identified('plugin_host_source_changed','论文共享任务的来源已变化，请重新准备。',origin));}
function identified(code:string,message:string,origin:DecisionOrigin):NativeHostError{const error=NativeHostError.forProfile(NativeProfile.SourceTrace,code,message).package(origin.packageKey);error.instanceId=origin.instanceId;error.requestId=origin.nativeRequestId;return error;}
