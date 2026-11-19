// Original closed safe failure observations. Raw SQL and bound values remain in their private owner.
import {conceptRejectionV1Message,type ConceptRejectionV1} from '@research-assistant/workbench-backend-sdk/concepts';
import type {BootstrapPhaseV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {DataError} from '../../data-interface/error.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
export type ConceptOutcome='notStarted'|'rolledBack'|'committed'|'unknown';
export const ConceptOutcome={NotStarted:'notStarted',RolledBack:'rolledBack',Committed:'committed',Unknown:'unknown'} as const;
export type ConceptProblem={kind:'domain';diagnostic:ConceptRejectionV1}|{kind:'missing'}|{kind:'revisionConflict'}|{kind:'data';diagnostic:PluginDataError}|{kind:'database';diagnostic:SafeDatabaseError}|{kind:'owner';diagnostic:string}|{kind:'binding'}|{kind:'codec'};
export class ConceptFailure extends Error{
 outcome:ConceptOutcome='notStarted';conceptId:string|null=null;currentRevision:bigint|null=null;semanticPhase:BootstrapPhaseV1|null=null;rollbackError:SafeDatabaseError|null=null;
 constructor(public phase:string,readonly problem:ConceptProblem){super('concept operation failed');this.name='ConceptFailure';}
 static new(phase:string,problem:ConceptProblem){return new ConceptFailure(phase,problem);}
 static data(phase:string,cause: unknown){if (!(cause instanceof PluginDataError)) throw cause; return new ConceptFailure(phase,{kind:'data',diagnostic:cause});}
 static sql(phase:string,cause:unknown){return new ConceptFailure(phase,{kind:'database',diagnostic:SafeDatabaseError.sql(phase,cause)});}
 static owner(cause: unknown){if (!(cause instanceof DataError)) throw cause; if(cause.kind==='Sql')return ConceptFailure.sql('owner',cause.cause);const code=cause.kind==='Unavailable'?'DATA_RUNTIME_UNAVAILABLE':cause.kind==='Pair'?'DATA_RUNTIME_PAIR_INVALID':cause.kind==='Log'?'DATA_RUNTIME_LOG':'DATA_RUNTIME_ADMISSION';return new ConceptFailure('owner',{kind:'owner',diagnostic:code});}
 static unknown(){const failure=new ConceptFailure('execution',{kind:'owner',diagnostic:'CONCEPT_WORKER_UNSETTLED'});failure.outcome='unknown';return failure;}
 native(){const problem=this.problem;let code:string,message:string;if(problem.kind==='domain'){code='invalid_input';message=conceptRejectionV1Message(problem.diagnostic);}else if(problem.kind==='missing'){code='not_found';message='找不到研究对象或来源锚点';}else if(problem.kind==='revisionConflict'){code='revision_conflict';message=this.currentRevision===null?'对象版本冲突':`对象版本冲突；当前版本为 ${this.currentRevision}`;}else if(problem.kind==='binding'){code='plugin_host_response_mismatch';message='概念准备与本次输入不匹配。';}else{code='storage_error';message='知识数据保存失败，请重试；若持续失败请检查本地存储状态';}if(this.outcome==='committed')message='概念已提交，返回读取失败；请刷新核对，禁止自动重放。'+message;if(this.outcome==='unknown')message='概念保存结果未知，禁止自动重试。'+message;const error=NativeHostError.forProfile(NativeProfile.NoteTraceDecision,code,message);error.currentRevision=this.currentRevision;if(problem.kind==='data')error.dataError=problem.diagnostic;error.concepts=this;return error;}
 toJSON(){return{phase:this.phase,outcome:this.outcome,conceptId:this.conceptId,currentRevision:this.currentRevision,problem:this.problem,...this.semanticPhase===null?{}:{semanticPhase:this.semanticPhase},...this.rollbackError===null?{}:{rollbackError:this.rollbackError.toJSON()}};}
}
