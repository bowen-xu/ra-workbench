// Original core/ai/structured_generation.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {ContextText,SubmissionInput} from '@research-assistant/agent-core/submission';
import type {PaperReadingSource} from './paper-reading-source.mts';
import type {PaperAnalysisSource} from './analysis-source.mts';
import type {WritingResourceSource} from '../agent/writing-resources.mts';
import type {Resource,Part} from '../agent/context-session/sources.mts';
import * as resources from '../structured-resources/index.mts';
import * as configuration from '../agent/context-session/configuration.mts';
import * as resourceGrants from '../agent/context-session/resource-grants.mts';
import {parts as resolveParts} from '../agent/context-session/group-scope.mts';
import {freeze} from '../agent/skills/application.mts';
import {freezeApplication} from '../agent/skills/injection.mts';
import {bindSkill} from './structured-generation/prompt.mts';
import {getRun} from './run-repository.mts';
import {loadSnapshot} from './paper-context/index.mts';
import {AiError} from './error.mts';
import {integer,text,type SqlRow} from './sql-values.mts';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
export * as prompt from './structured-generation/prompt.mts';
export async function paperGrants(db:Connection,paper:string,attachments:readonly string[],conversation:string,kind:string,sourceSnapshot:string|null,writingSource:WritingResourceSource|null,observed?:configuration.ConfigurationObservation):Promise<ContextText[]> {
  const migrated=await db.get("select exists(select 1 from sqlite_master where type='table' and name='structured_paper_template_owners') as present") as SqlRow;if(integer(migrated,'present')===0n)return [];
  let target;try{await resources.requireLegacyImported(db,paper);await resources.ensurePaperResources(db,paper);target=await resources.findByPaper(db,paper,kind);}catch(cause){throw resourceError(cause);}const frozenTemplate=kind==='structuredReading'?target.templateRef:null;
  const parts:Part[]=attachments.map(id=>({resource:{kind:'paper',resourceId:paper,attachmentId:id,pageIndex:null},label:'来源 PDF',selected:true,access:'readOnly'}));parts.push({resource:{kind:'structuredObject',resourceId:target.id,access:'readWrite'},label:target.title,selected:true,access:'readWrite'});
  for(const other of ['portrait','structuredReading']){if(other===kind)continue;let value;try{value=await resources.findByPaper(db,paper,other);}catch(cause){throw resourceError(cause);}parts.push({resource:{kind:'structuredObject',resourceId:value.id,access:'readWrite'},label:value.title,selected:true,access:'readWrite'});}
  let template;try{template=await resources.ensurePaperTemplate(db,paper);}catch(cause){throw resourceError(cause);}const writableTemplate=template.id;parts.push({resource:{kind:'structuredObject',resourceId:template.id,access:'readWrite'},label:'本文阅读模板建议',selected:true,access:'readWrite'});
  const selected:Resource[]=[{kind:'paperGroup',resourceId:paper,parts,newMemberAccess:null,groupAccess:'readWrite'}];if(target.templateRef&&writableTemplate!==target.templateRef.resourceId){let header;try{header=await resources.getHeader(db,target.templateRef.resourceId);}catch(cause){throw resourceError(cause);}const resource:Resource={kind:'structuredObject',resourceId:target.templateRef.resourceId,access:'readOnly'};if(header.paperId===paper)parts.push({resource,label:header.title,selected:true,access:'readOnly'});else selected.push(resource);}
  selected.push({kind:'templateCatalog',resourceId:resources.TEMPLATE_CATALOG_ID,access:'readOnly'});let configured:Resource[],grants:ContextText[];try{const prior=observed===undefined?null:await configuration.readIn(db,conversation);await configuration.seedIn(db,conversation,selected,writingSource);const state=configuration.configurationState(prior,observed),inventories=state?.inventories;configured=await configuration.resourcesIn(db,conversation);grants=await resourceGrants.grants(db,configured,writingSource,inventories,state?.labels,state?.ownership);for(const value of configured){if(value.kind==='paperGroup'&&value.newMemberAccess!==null&&value.resourceId===paper){const parts=await resolveParts(db,value,writingSource,inventories,state?.labels,state?.ownership);grants.push(...await resourceGrants.grants(db,[{kind:'paperGroup',resourceId:value.resourceId,parts,newMemberAccess:null,groupAccess:null}],writingSource,inventories,undefined,state?.ownership));}}}catch{throw new AiError('TemporaryUnavailable');}
  const decorated = grants.map(grant => {
    const pinned = grant.resourceId === target.id ? frozenTemplate : null;
    if (sourceSnapshot === null && pinned === null) return grant;
    try {
      const value = decodeJsonValue(Buffer.from(grant.anchor ?? '{}'));
      if (value !== null && !isJsonObject(value)) throw new Error('invalid resource grant anchor');
      const anchor = {...value};
      if (sourceSnapshot !== null) anchor.sourceSnapshotId = sourceSnapshot;
      if (pinned !== null) anchor.frozenTemplateRef = writeShape(resources.TemplateRefSerde.shape, pinned);
      return {...grant, anchor: Buffer.from(encodeCanonicalJsonValue(anchor)).toString()};
    } catch {throw new AiError('TemporaryUnavailable');}
  });
  decorated.sort((a,b)=>Number(a.resourceId!==target.id)-Number(b.resourceId!==target.id));return decorated;
}
export function requireWritableTarget(grants:readonly ContextText[],target:string):void {if(grants.some(source=>{if(source.resourceId!==target)return false;try{const anchor=decodeJsonValue(Buffer.from(source.anchor??'null'));return isJsonObject(anchor)&&anchor.contextAccess==='readWrite';}catch{return false;}}))return;throw new AiError('InvalidInput','内部任务目标未授予读写权限，请在上下文管理中选择目标并允许读写');}
export async function bindTaskSkill(root:string,kind:string,input:SubmissionInput):Promise<SubmissionInput>{const name=kind==='portrait'?'generate-paper-portrait':'edit-structured-resources';let catalog;try{catalog=await freeze(root,'');}catch{throw new AiError('TemporaryUnavailable');}const descriptor=catalog.find(value=>value.descriptor.name===name);if(!descriptor)throw new AiError('InvalidInput',`本任务需要技能 ${name}；请先在 Agent 资源设置中启用或导入该技能`);const bound=bindSkill(input,descriptor.descriptor);try{const [skills,instructions]=await freezeApplication(root,bound.text,bound.userInput);return {...bound,skills,skillInstructions:instructions};}catch{throw new AiError('InvalidInput','内部任务技能引用已失效，请重新开始');}}
function resourceError(error:unknown):AiError{return new AiError('InvalidInput',String(error));}
export async function seedExistingContext(analysisSource:PaperAnalysisSource|null,source:PaperReadingSource|null,db:Connection,conversation:string,writingSource:WritingResourceSource|null):Promise<void>{const configured=await db.get('select exists(select 1 from agent_context_configurations where conversation_id=?1) as present',[conversation]) as SqlRow;if(integer(configured,'present')!==0n)return;const active=await db.get('select exists(select 1 from agent_conversations where id=?1 and archived=0) as present',[conversation]) as SqlRow;if(integer(active,'present')===0n)return;const row=await db.get("select b.ai_run_id from agent_legacy_ai_run_bindings b join ai_runs r on r.id=b.ai_run_id where b.conversation_id=?1 and r.task_kind in ('paper_overview','paper_profile_classification') order by r.created_at desc,r.id desc limit 1",[conversation]) as SqlRow|undefined;if(row){if(!source)throw new AiError('CapabilityUnavailable','native.source.paper_reading_source');const run=await getRun(db,text(row,'ai_run_id')),paper=run.scopeItems.find(value=>value.parentObjectId!==null)?.parentObjectId;if(!paper)throw new AiError('InvalidInput','旧内部任务缺少可信所属文献');await paperGrants(db,paper,run.scopeItems.filter(value=>value.itemKind==='attachment').map(value=>value.objectId),conversation,run.taskKind==='paper_profile_classification'?'portrait':'structuredReading',null,writingSource);return;}
  let workflow:readonly[string,string]|null;if(analysisSource){try{workflow=await analysisSource.conversationContext(db,conversation);}catch(cause){throw (cause as {intoAiError():AiError}).intoAiError();}}else{const bound=await db.get('select exists(select 1 from agent_paper_analysis_bindings b join paper_analysis_workflows w on w.id=b.workflow_id where b.conversation_id=?1) as present',[conversation]) as SqlRow;if(integer(bound,'present')!==0n)throw new AiError('CapabilityUnavailable','native.source.paper_analysis_source');workflow=null;}if(workflow){if(!source)throw new AiError('CapabilityUnavailable','native.source.paper_reading_source');const [paper,snapshot]=workflow,frozen=(await loadSnapshot(source,db,snapshot)).intoReadingResult();await paperGrants(db,paper,frozen.attachmentStatuses.map(value=>value.attachmentId),conversation,'structuredReading',snapshot,writingSource);}
}
