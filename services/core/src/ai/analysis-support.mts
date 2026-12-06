// Original core/ai/analysis_support.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {AgentModelResolver} from '../agent/model.mts';
import type {AgentSessionService} from '../agent/service.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {SubmissionInput,ContextText} from '@research-assistant/agent-core/submission';
import type {SubmissionSkill} from '@research-assistant/agent-core/skills';
import type {SkillInstructions} from '@research-assistant/agent-core/skills/instructions';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {WritingResourceSource} from '../agent/writing-resources.mts';
import type {ConfigurationObservation} from '../agent/context-session/configuration.mts';
import type {DoclingPaperOverviewDraft} from './paper-analysis-contracts.mts';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
import {readTurnOutcome} from '../agent/repository/projection.mts';
import {insertIn} from '../agent/repository/submissions.mts';
import {validateMentions} from '../agent/skills/injection.mts';
import {freezeGrants} from '../agent/skills/steering.mts';
import {paperGrants,bindTaskSkill} from './structured-generation.mts';
import {prepareSources} from './paper-generation.mts';
import {runDoclingPaperOverview} from './paper-overview-docling.mts';
import {isPaperContextError} from '../agent/reading-context.mts';
import {AiError,AiCommandError} from './error.mts';
import {text,integer,optionalInteger,type SqlRow} from './sql-values.mts';
export {AiCommandError};
export {AnalysisResources} from './analysis-support/resources.mts';
import type {AnalysisResources} from './analysis-support/resources.mts';
export * from './analysis-support/runner.mts';
export class AnalysisSupportError extends Error {
  static paperContext(error: unknown): AnalysisSupportError {
    if (!isPaperContextError(error)) throw error;
    switch (error) {
      case 'invalidInput': case 'conflict': case 'budget': return new AnalysisSupportError(new AiError('InvalidInput', '论文分析共享上下文无效或超过预算'));
      case 'unavailable': case 'corrupt': return new AnalysisSupportError(new AiError('TemporaryUnavailable'));
    }
  }
constructor(readonly error:AiError){super(error.message);}intoAiError(){return this.error;}intoCommandError(){return AiCommandError.from(this.error);}static canceled(){return new AnalysisSupportError(new AiError('Canceled'));}}
export type FrozenResources=readonly[readonly SubmissionSkill[],readonly SkillInstructions[],readonly UserInput[]];
export interface CandidateOutcome{candidateId:string;inputHash:string;outputHash:string;inputTokens:bigint|null;outputTokens:bigint|null}
export class AnalysisJournal {
  constructor(private readonly db:Connection){}
  grants(paper:string,attachments:readonly string[],conversation:string,kind:string,snapshot:string,writing:WritingResourceSource|null,observed?:ConfigurationObservation):Promise<ContextText[]>{return paperGrants(this.db,paper,attachments,conversation,kind,snapshot,writing,observed);}
  async managedTemplates():Promise<boolean>{const row=await this.db.get("select exists(select 1 from sqlite_master where type='table' and name='structured_paper_template_owners') as present") as SqlRow;return integer(row,'present')!==0n;}
  async ensureCompleted(attempt:string):Promise<void>{const row=await this.db.get('select conversation_id, turn_id from agent_paper_analysis_submissions where attempt_id = ?1',[attempt]) as SqlRow|undefined;if(!row)return;let conversation:string,turn:string;try{conversation=normalizeUuid(text(row,'conversation_id'));turn=normalizeUuid(text(row,'turn_id'));}catch{throw new AnalysisSupportError(new AiError('TemporaryUnavailable'));}if(await readTurnOutcome(this.db,conversation,turn)!=='completed')throw new AnalysisSupportError(new AiError('TemporaryUnavailable'));}
  async candidateMatches(run:string,candidate:string):Promise<boolean>{const row=await this.db.get('select exists(select 1 from ai_candidates where id = ?1 and run_id = ?2) as present',[candidate,run]) as SqlRow;return integer(row,'present')!==0n;}
  async candidateOutcome(run:string,kind:string):Promise<CandidateOutcome>{const row=await this.db.get('select candidate.id, run.scope_hash, revision.payload_hash, run.input_tokens, run.output_tokens from ai_candidates candidate join ai_candidate_revisions revision on revision.candidate_id = candidate.id and revision.revision = candidate.current_revision join ai_runs run on run.id = candidate.run_id where candidate.run_id = ?1 and candidate.candidate_kind = ?2',[run,kind]) as SqlRow|undefined;if(!row)throw new AnalysisSupportError(new AiError('InvalidInput','AI 运行没有生成预期候选'));return {candidateId:text(row,'id'),inputHash:text(row,'scope_hash'),outputHash:text(row,'payload_hash'),inputTokens:optionalInteger(row,'input_tokens'),outputTokens:optionalInteger(row,'output_tokens')};}
}
export class AnalysisExecution {
  constructor(private readonly store:AppStore,private readonly credentials:JsonCredentialStore,private readonly models:AgentModelResolver,private readonly sessions:AgentSessionService){}
  async prepare(paper:string,attachments:readonly string[]):Promise<void>{await prepareSources(this.store,paper,attachments);}
  async overview(draft:DoclingPaperOverviewDraft,signal:CancellationSignal):Promise<string>{try{return (await runDoclingPaperOverview(this.store.clone(),this.credentials.clone(),this.models.clone(),draft,signal,this.sessions)).id;}catch(cause){throw AiCommandError.from(cause);}}
}
export interface AnalysisSubmission{attempt:string;conversation:string;request:string;input:SubmissionInput;paper:string;snapshot:string;taskKind:string}
export class AnalysisAdmission {
  constructor(private readonly transaction:Connection){}
  async bindWorkflow(workflow:string,conversation:string,paper:string,snapshot:string):Promise<void>{await this.transaction.run("insert into agent_paper_analysis_bindings (workflow_id, conversation_id, paper_id, context_snapshot_id, created_at) values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",[workflow,conversation,paper,snapshot]);}
  async admit(resources:AnalysisResources|null,submission:AnalysisSubmission):Promise<void>{const {attempt,conversation,request,input:originalInput,paper,snapshot,taskKind}=submission;const input=resources?await bindTaskSkill(resources.store.agentConfigurationDirectory(),taskKind,originalInput):originalInput;let record;try{record=await insertIn(this.transaction,conversation,request,input);}catch(cause){throw new AnalysisSupportError(new AiError((cause as {kind:string}).kind==='InvalidInput'?'InvalidInput':'TemporaryUnavailable',(cause as {kind:string}).kind==='InvalidInput'?'论文分析输入超出共享提交容量或格式无效':undefined));}if(resources){try{await validateMentions(resources.store,this.transaction,record.input.userInput,record.input.context);}catch{throw new AnalysisSupportError(new AiError('InvalidInput','资源引用已失效或尚未授权'));}try{await freezeGrants(this.transaction,resources.store,record);}catch{throw new AnalysisSupportError(new AiError('TemporaryUnavailable'));}}await this.transaction.run("insert into agent_paper_analysis_submissions (attempt_id, conversation_id, request_id, turn_id, context_snapshot_id, paper_id, created_at) values (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",[attempt,conversation,request,record.turn_id,snapshot,paper]);}
  async complete(attempt:string,run:string,candidate:string):Promise<void>{await this.transaction.run("update agent_paper_analysis_submissions set ai_run_id = ?2, candidate_id = ?3, terminal_status = 'succeeded', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where attempt_id = ?1",[attempt,run,candidate]);}
  async fail(attempt:string,status:string):Promise<void>{await this.transaction.run("update agent_paper_analysis_submissions set terminal_status = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where attempt_id = ?1",[attempt,status]);}
}
