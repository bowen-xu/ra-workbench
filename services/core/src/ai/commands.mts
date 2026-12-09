// Original core/ai/commands.rs, Workbench c54f796. Desktop command state is passed explicitly.
import type {AppHandle} from '../runtime/app-handle.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {AgentModelResolver} from '../agent/model.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AiRunManager} from './index.mts';
import type {CodexAppServerManager} from './codex-app-server.mts';
import type {AiTaskSpecDraft,AiRun,AiCandidateRevisionDraft,AiCitationAssessmentDraft,AiAttentionFeedbackDraft,AiCandidateSummaryVersionDraft,AiCandidateSummarySelectionDraft,AiCandidateSummaryDiscardDraft,LlmProviderConfigDraft,LlmModelRouteDraft} from './model.mts';
import * as llm from './llm-configuration.mts';
import * as candidates from './candidate-repository.mts';
import * as citations from './citation-assessment-repository.mts';
import * as attention from './attention-feedback-repository.mts';
import * as summaries from './candidate-summary-repository.mts';
import * as review from './review-repository.mts';
import * as runs from './run-repository.mts';
import {insertPluginAiRunGuarded, previewPluginAiTask} from './plugin-task-admission.mts';
import {aiTaskRegistry} from './task-registry.mts';
import * as states from './run-state-repository.mts';
import * as settings from './settings-repository.mts';
import {testProviderConnection} from './run-manager.mts';
import {enrichModels} from './model-metadata.mts';
import {prepareSources} from './paper-generation.mts';
import {start as startPortrait} from './portrait-run.mts';
import {start as startSuggestion} from './suggestion-task.mts';
import {AiError,AiCommandError} from './error.mts';
async function command<T>(operation:()=>Promise<T>):Promise<T>{try{return await operation();}catch(cause){throw cause instanceof AiCommandError?cause:AiCommandError.from(cause);}}
export function getLlmConfiguration(store:AppStore,credentials:JsonCredentialStore){return command(()=>store.query(db=>llm.getConfiguration(db,credentials)));}
export function saveLlmProviderConfig(store:AppStore,credentials:JsonCredentialStore,draft:LlmProviderConfigDraft){return command(()=>store.query(db=>llm.saveProvider(db,credentials,draft)));}
export function saveLlmModelRoutes(store:AppStore,credentials:JsonCredentialStore,drafts:readonly LlmModelRouteDraft[]){return command(()=>store.query(db=>llm.saveRoutes(db,credentials,drafts)));}
export function fetchLlmProviderModels(app:AppHandle,store:AppStore,credentials:JsonCredentialStore,providerId:string,models:AgentModelResolver,refresh:boolean|null){return command(async()=>{if(providerId==='openai')return models.chatgptModels(refresh??false);const [provider,credential]=await store.clone().blocking(local=>local.query(db=>llm.providerForModelFetch(db,credentials.clone(),providerId))),result=await llm.fetchModels(provider,credential);return enrichModels(app,result);});}
export function getChatgptAccountStatus(codex:CodexAppServerManager){return command(async()=>{try{return await codex.accountStatus();}catch(cause){if(cause instanceof AiError&&(cause.kind==='InvalidInput'||cause.kind==='TemporaryUnavailable'))return {runtimeAvailable:false,configured:false,authType:'',email:null,planType:null};throw cause;}});}
export function startChatgptLogin(codex:CodexAppServerManager){return command(()=>codex.startLogin());}
export function cancelChatgptLogin(codex:CodexAppServerManager,loginId:string){return command(async()=>{await codex.cancelLogin(loginId);return true;});}
export function logoutChatgpt(codex:CodexAppServerManager,models:AgentModelResolver){return command(async()=>{await codex.logout();await models.invalidateChatgptModels();return true;});}
export function getAiCredentialSummary(credentials:JsonCredentialStore,providerId:string){return command(()=>credentials.summary(providerId));}
export function setAiCredential(credentials:JsonCredentialStore,providerId:string,apiKey:string){return command(()=>credentials.set(providerId,apiKey));}
export function deleteAiCredential(credentials:JsonCredentialStore,providerId:string){return command(()=>credentials.delete(providerId));}
export function listAiProviderOverviews(store:AppStore,credentials:JsonCredentialStore){return command(()=>store.query(db=>settings.listProviderOverviews(db,credentials)));}
export function testAiProvider(store:AppStore,credentials:JsonCredentialStore,models:AgentModelResolver,providerId:string){return command(async()=>{const configured=await store.clone().blocking(local=>local.query(db=>settings.getProviderSettings(db,credentials.clone(),providerId)));return testProviderConnection(configured,credentials,models);});}
function isPluginProvidedAiTask(store:AppStore,kind:string):boolean{return typeof store.aiTasks==='function'&&(store.aiTasks()?.has(kind)??false)&&!aiTaskRegistry.has(kind);}
export function previewAiTask(store:AppStore,credentials:JsonCredentialStore,draft:AiTaskSpecDraft){return command(async()=>{if(isPluginProvidedAiTask(store,draft.taskKind))return store.clone().blocking(local=>local.query(db=>previewPluginAiTask(db,credentials.clone(),draft)));const binding=store.nativeNoteTrace();if(['paper_profile_classification','paper_suggestions','reference_extraction','matrix_synthesis'].includes(draft.taskKind)&&binding)return binding.service.previewAnalysisOverview(store.clone(),credentials.clone(),binding.packageKey,draft);return store.clone().blocking(local=>local.query(db=>runs.previewTask(local.requireGenerationPolicySource(),db,credentials.clone(),draft)));});}
export function startAiRun(app:AppHandle,store:AppStore,credentials:JsonCredentialStore,manager:AiRunManager,draft:AiTaskSpecDraft){return command(async()=>{if(!isSupportedAiTask(draft.taskKind,store))throw new AiError('InvalidInput','当前里程碑尚不支持执行该 AI 任务');if(isPluginProvidedAiTask(store,draft.taskKind)){const run=await store.clone().blocking(async local=>{await using db=await local.connection();return insertPluginAiRunGuarded(db,credentials.clone(),draft);});return registerAndSpawn(app,store.clone(),credentials.clone(),manager.clone(),run);}if(draft.taskKind==='paper_profile_classification'&&store.nativeNoteTrace())return startPortrait(app,store.clone(),credentials.clone(),manager.clone(),draft);if(['paper_suggestions','reference_extraction','matrix_synthesis'].includes(draft.taskKind)&&store.nativeNoteTrace())return startSuggestion(app,store.clone(),credentials.clone(),manager.clone(),draft);if(draft.taskKind==='paper_profile_classification'){const preview=await store.clone().blocking(local=>local.query(async db=>{const preview=await runs.previewTask(local.requireGenerationPolicySource(),db,credentials.clone(),draft);if(draft.confirmedScopeHash!==preview.scopeHash)throw new AiError('InvalidInput','任务范围已变化，请重新确认外发预览');if(preview.requiresCloudConsent&&draft.cloudConsentVersion!=='ai-cloud-consent-v1')throw new AiError('InvalidInput','启动云端任务前必须确认本次外发范围');return preview;}));const paper=preview.scopeItems[0]?.parentObjectId;if(paper==null)throw new AiError('InvalidInput','画像任务缺少所属文献');await prepareSources(store,paper,preview.scopeItems.map(scope=>scope.objectId));}const run=await store.clone().blocking(async local=>{await using db=await local.connection();return runs.insertRunGuarded(local.requirePaperGenerationSource(),local.requireGenerationPolicySource(),db,credentials.clone(),draft,null);});return registerAndSpawn(app,store.clone(),credentials.clone(),manager.clone(),run);});}
export async function registerAndSpawn(app:AppHandle,store:AppStore,credentials:JsonCredentialStore,manager:AiRunManager,run:AiRun):Promise<AiRun>{let signal;try{signal=await manager.register(run.id);}catch(cause){const error=cause as AiError;await store.clone().blocking(async local=>{await using db=await local.connection();await states.finishRunGuarded(db,run.id,'failed',error.code(),'该 AI 运行已启动或运行 ID 无效',null);});throw error;}manager.spawn(app,store,credentials,run,signal);return run;}
export function isSupportedAiTask(kind:string,store?:AppStore):boolean{return kind==='provider_diagnostic'||aiTaskRegistry.has(kind)||(typeof store?.aiTasks==='function'?(store.aiTasks()?.has(kind)??false):false)||runs.usesSharedAgentCompatibility(kind);}
export function listAiCandidates(store:AppStore,projectId:string|null,paperId:string|null){return command(()=>store.clone().blocking(local=>local.query(db=>candidates.listCandidates(db,projectId,paperId))));}
export function reviseAiCandidate(store:AppStore,draft:AiCandidateRevisionDraft){return command(async()=>{const binding=store.nativeNoteTrace();if(binding)return binding.service.reviseAnalysisCandidate(store.clone(),binding.packageKey,draft);return store.clone().blocking(local=>local.query(db=>candidates.reviseCandidate(local.requireGenerationPolicySource(),db,draft)));});}
export function recordAiCitationAssessment(store:AppStore,draft:AiCitationAssessmentDraft){return command(async()=>{const binding=store.nativeNoteTrace();if(binding)return binding.service.recordCandidateCitationAssessment(store.clone(),binding.packageKey,draft);return store.clone().blocking(local=>local.query(db=>citations.recordCitationAssessment(local.requireGenerationPolicySource(),db,draft)));});}
export function recordAiEvidenceInspection(store:AppStore,candidateId:string,candidateRevision:bigint,evidenceItemId:string){return command(()=>store.query(db=>review.recordEvidenceInspection(db,candidateId,candidateRevision,evidenceItemId)));}
export function recordAiAttentionFeedback(store:AppStore,draft:AiAttentionFeedbackDraft){return command(()=>store.query(db=>attention.recordAttentionFeedback(store.requireGenerationPolicySource(),db,draft)));}
export function createAiCandidateSummaryVersion(store:AppStore,draft:AiCandidateSummaryVersionDraft){return command(()=>store.query(db=>summaries.createSummaryVersion(db,draft)));}
export function selectAiCandidateSummaryVersion(store:AppStore,draft:AiCandidateSummarySelectionDraft){return command(()=>store.query(db=>summaries.selectSummaryVersion(db,draft)));}
export function discardOtherAiCandidateSummaryVersions(store:AppStore,draft:AiCandidateSummaryDiscardDraft){return command(()=>store.query(db=>summaries.discardOtherSummaryVersions(db,draft)));}
export function getAiRun(store:AppStore,manager:AiRunManager,runId:string){return command(async()=>{const error=manager.terminalUnknown(runId);if(error)throw error;return store.query(db=>runs.getRun(db,runId));});}
export function listAiRuns(store:AppStore,limit:bigint|null){return command(()=>store.query(db=>runs.listRuns(db,limit??25n)));}
export function cancelAiRun(store:AppStore,manager:AiRunManager,runId:string){return command(async()=>{const requested=await store.query(db=>states.requestCancel(db,runId)),signaled=await manager.cancel(runId);return requested||signaled;});}
