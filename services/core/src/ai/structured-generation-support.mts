// Original core/ai/structured_generation_support.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {ContextText,SubmissionInput} from '@research-assistant/agent-core/submission';
import type {PromptResourceV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
import type {CompletionTemplateV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/submission';
import type {ConfigurationObservation} from '../agent/context-session/configuration.mts';
import {resource} from '../agent/context-session/resource-grants.mts';
import {initial} from '../agent/execution/resource-context.mts';
import * as resources from '../structured-resources/index.mts';
import {prompt} from '../system-documents/index.mts';
import {paperGrants,requireWritableTarget as checkTarget} from './structured-generation.mts';
import {getRun} from './run-repository.mts';
import {loadBundle} from './evidence-repository.mts';
import {AiError} from './error.mts';
import type {ProviderInput} from './generation-contracts.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {text,optionalText,integer,type SqlRow} from './sql-values.mts';
export interface StructuredTarget{id:string;sourceUri:string}
export type PromptResource=PromptResourceV1;
export function promptResource(source:ContextText):PromptResource|null{const value=resource(source);if(value===null)return null;if(value.kind==='paper')return {paper:{resourceId:value.resourceId,attachmentId:value.attachmentId}};return value.kind==='templateCatalog'?'templateCatalog':'other';}
export function initialContext(context:readonly ContextText[]):string|null{try{return initial(context);}catch{throw new AiError('TemporaryUnavailable');}}
export function decorateSubmission(input:ProviderInput,submission:SubmissionInput,system:string):ProviderInput {const scope=initialContext(submission.context);return {...input,auditText:submission.text,messages:[{role:'user',text:submission.text,images:[]}],systemText:scope===null?system:`${system}\n\n${scope}`};}
export const requireWritableTarget=checkTarget;
export class StructuredGenerationFacts {
  constructor(private readonly db:Connection,private readonly store:AppStore){}
  async present():Promise<boolean>{const row=await this.db.get("select exists(select 1 from sqlite_master where type='table' and name='structured_resources') as present") as SqlRow;return integer(row,'present')!==0n;}
  async run(conversation:string,request:string,kinds:readonly[string,string]){const row=await this.db.get('select r.id from ai_runs r join agent_legacy_ai_run_bindings b on b.ai_run_id=r.id where b.conversation_id=?1 and b.request_id=?2 and r.task_kind in (?3,?4)',[conversation,request,...kinds]) as SqlRow|undefined;return row?getRun(this.db,text(row,'id')):null;}
  async bundle(run:string){const row=await this.db.get('select id from ai_evidence_bundles where run_id=?1',[run]) as SqlRow;const id=text(row,'id');return [id,await loadBundle(this.db,id)] as const;}
  grants(paper:string,attachments:readonly string[],conversation:string,kind:string,snapshot:string,observed?:ConfigurationObservation){return paperGrants(this.db,paper,attachments,conversation,kind,snapshot,this.store.writingResourceSource(),observed);}
  async target(paper:string,kind:string):Promise<StructuredTarget>{try{const value=await resources.findByPaper(this.db,paper,kind);return {id:value.id,sourceUri:value.sourceUri};}catch(cause){throw resourceError(cause);}}
  async promptTemplates():Promise<readonly[string,string]>{const root=this.store.agentConfigurationDirectory();try{return [await prompt(root,'structured-task'),await prompt(root,'structured-reading-contract')];}catch(cause){throw new AiError('InvalidInput',String(cause));}}
  async writableTemplate(paper:string,grants:readonly ContextText[]):Promise<readonly[string,string]|null>{const template=await this.target(paper,'readingTemplate');try{checkTarget(grants,template.id);return [template.id,template.sourceUri];}catch{return null;}}
  async completionReceipt(resource:string,template:string|null,conversation:string,request:string):Promise<readonly[JsonValue,CompletionTemplateV1]>{if(await this.latestStatus(resource,conversation,request)!=='applied'||await this.hasOwnedDraft(resource,conversation))throw new AiError('InvalidInput','本轮目标尚有未成功应用的修改；修复草稿已保留，请继续修复后完成');const content=await this.appliedContent(conversation,request,resource);if(content===null)throw new AiError('InvalidInput','本轮尚未成功写入目标资源；修复草稿仍保留，可在内部对话继续修改');let completion:CompletionTemplateV1;if(template!==null){const content=await this.templateContent(template);if(await this.templateHasDraft(template,conversation))throw new AiError('InvalidInput','本文阅读模板仍有未应用的修复草稿；请修复后继续');completion={kind:'required',content};}else completion={kind:'notRequired'};return [content.some,completion];}
  async latestStatus(resource:string,conversation:string,request:string):Promise<string|null>{const row=await this.db.get("select json_extract(result_json,'$.status') as status from structured_resource_operations where resource_id=?1 and conversation_id=?2 and submission_id=?3 order by rowid desc limit 1",[resource,conversation,request]) as SqlRow|undefined;return row?optionalText(row,'status'):null;}
  async hasOwnedDraft(resource:string,conversation:string):Promise<boolean>{try{return await resources.hasOwnedDraft(this.db,resource,conversation);}catch(cause){throw resourceError(cause);}}
  async appliedContent(conversation:string,request:string,resource:string){try{return await resources.appliedContentForSubmission(this.db,conversation,request,resource);}catch(cause){throw resourceError(cause);}}
  async templateContent(resource:string){try{return (await resources.get(this.db,resource)).content;}catch(cause){throw resourceError(cause);}}
  async templateHasDraft(resource:string,conversation:string):Promise<boolean>{try{return (await resources.readText(this.db,resource,conversation,false)).draft!==null;}catch(cause){throw resourceError(cause);}}
}
function resourceError(cause:unknown):AiError{return new AiError('InvalidInput',String(cause));}
