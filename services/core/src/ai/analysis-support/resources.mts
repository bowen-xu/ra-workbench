// Original core/ai/analysis_support/resources.rs, Workbench c54f796.
import {realpath} from 'node:fs/promises';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {LlmModelSelectionDraft} from '../reading-contracts.mts';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import {freezeApplication,loadPrompts} from '../../agent/skills/injection.mts';
import {freezeSources} from '../../agent/skills/application.mts';
import {resolveModelSelection} from '../llm-configuration.mts';
import {AiError} from '../error.mts';
import {AnalysisSupportError,type FrozenResources} from '../analysis-support.mts';
export class AnalysisResources {
  constructor(readonly store:AppStore){}
  async freezeApplicationResources(sourceIds:readonly string[],references:readonly UserInput[]):Promise<FrozenResources>{if(references.length>0){if(references.some(value=>value.type==='text'))throw new AnalysisSupportError(new AiError('InvalidInput','资源选择不能包含额外文本'));const input:UserInput[]=[{type:'text',text:'Extract',textElements:[]},...references], [skills,prompts]=await this.freezeReferences('Extract',input);return [skills,prompts,[...references]];}return this.freezeSources(sourceIds);}
  selection(db:Connection,route:string,selection:LlmModelSelectionDraft|null){return resolveModelSelection(db,route,selection);}
  async freezeReferences(prompt:string,input:readonly UserInput[]){try{return await freezeApplication(this.store.agentConfigurationDirectory(),prompt,input);}catch{throw new AnalysisSupportError(new AiError('InvalidInput','技能引用已失效，请重新选择'));}}
  async freezeSources(ids:readonly string[]):Promise<FrozenResources>{try{const skills=await freezeSources(this.store.agentConfigurationDirectory(),ids),root=await realpath(this.store.agentConfigurationDirectory()),prompts=await loadPrompts(root,skills,()=>{});return [skills,prompts,[]];}catch{throw new AnalysisSupportError(new AiError('TemporaryUnavailable'));}}
}
