// Original core/ai/docling_execution/terminal.rs, Workbench c54f796.
import type {NativeDoclingHost} from './native.mts';
import {journal,elapsedMs,outcomeUnknown,finishFailed} from './native.mts';
import type {PreparedOverviewRunState} from './workflow.mts';
import type {PaperGenerationResponse} from '../generation-contracts.mts';
import {hashText} from '../generation-support.mts';
import * as states from '../run-state-repository.mts';
import {getRun} from '../run-repository.mts';
import type {AiError} from '../error.mts';
export async function finishSuccess(host:NativeDoclingHost,state:PreparedOverviewRunState,response:PaperGenerationResponse){const {content,inputTokens,outputTokens}=response;await journal(host.store,db=>states.completeStage(db.raw,state.generationStageId,{outputHash:hashText(content),inputTokens,outputTokens,durationMs:elapsedMs(state.generationStarted)}));const started=process.hrtime.bigint(),validation=await journal(host.store,db=>states.beginStage(db.raw,state.run.id,'validating',hashText(content)));let candidate;try{candidate=await host.service.saveAnalysisCandidate(host.store.clone(),host.key,state.run.id,state.bundle,content);}catch(cause){const error=cause as AiError;if(outcomeUnknown(error))throw error;await journal(host.store,db=>states.failStage(db.raw,validation,error.code(),'结构化阅读候选校验失败；未保存 provider 原始响应',elapsedMs(started))).catch(()=>{});await finishFailed(host.store,state.run.id,error);throw error;}await journal(host.store,db=>states.completeStage(db.raw,validation,{outputHash:candidate.payloadHash(),inputTokens:null,outputTokens:null,durationMs:elapsedMs(started)}));await journal(host.store,db=>states.finishRunGuarded(db,state.run.id,'needs_review',null,null,[inputTokens??0n,outputTokens??0n,0n,0n]));return journal(host.store,db=>getRun(db.raw,state.run.id));}
