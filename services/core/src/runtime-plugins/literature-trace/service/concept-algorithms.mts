import {traceRuntimeError} from '../service-error.mts';
// Original algorithm stages retain separate autocommit start/finish and one explicit result transaction.
import type {ConceptAlgorithmRun,SharedFoundationsDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms';
import type {KnowledgeValidationInputV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {AppStore} from '../../../storage/index.mts';
import {AiError} from '../../../ai/error.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import * as guardedTransaction from '../../../data-interface/guarded-transaction.mts';
import {OwnedTransaction,BoundaryError,settleWith,confirmWith,type HbsOutcome,type Outcome} from '../../../hbs-storage/boundary.mts';
import {KnowledgeSql,PromotionError} from '../../literature-knowledge-promotion/index.mts';
import {AlgorithmRequest} from '../../literature-knowledge-promotion/algorithm-io.mts';
import * as algorithmRuns from '../../literature-knowledge-promotion/algorithm-runs.mts';
import * as evolution from '../../literature-knowledge-promotion/evolution.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import type {SafeDatabaseError} from '../../native/safe-database-error.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
import {NativeKnowledgePolicy} from './knowledge-policy.mts';
import * as knowledgeFailure from './knowledge-failure.mts';
import {identified} from './concept-capture.mts';
type Pause=readonly[bigint,KnowledgeValidationInputV1];
interface StartedAlgorithm{id:string;initial:{Ok:undefined}|{Err:PromotionError<Pause>}}
async function worker<T>(run:()=>Promise<T>,join:()=>NativeHostError):Promise<T>{const task=new OwnedTask(async()=>{try{return{Ok:await run()} as const;}catch(cause){if(cause instanceof NativeHostError||cause instanceof AiError||cause instanceof PromotionError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw join();}if('Err'in result)throw result.Err;return result.Ok;}
export async function conceptEvolution(self:LiteratureTraceService,store:AppStore,key:string,conceptId:string):Promise<ConceptAlgorithmRun>{return runAlgorithm(self,store,key,AlgorithmRequest.evolution(conceptId));}
export async function sharedFoundations(self:LiteratureTraceService,store:AppStore,key:string,draft:SharedFoundationsDraft):Promise<ConceptAlgorithmRun>{return runAlgorithm(self,store,key,AlgorithmRequest.foundations(draft));}
async function runAlgorithm(self:LiteratureTraceService,store:AppStore,key:string,request:AlgorithmRequest){return worker(()=>algorithmOwned(self,store,key,request),()=>mutationError(null,'worker','unknown',key,null));}
async function algorithmOwned(self:LiteratureTraceService,store:AppStore,key:string,request:AlgorithmRequest):Promise<ConceptAlgorithmRun>{
  self.available();const lifetime=await self.doiOperations.read();
  try{
    const sql=await algorithmSql(self,key,request.needsFoundationResources()),policy=new NativeKnowledgePolicy(null,request.sourceMessage());
    let started:StartedAlgorithm;
    for(;;){
      self.available();
      try{
        started=await worker(async()=>{
          let guard;try{guard=await store.connection();}catch(cause){throw new PromotionError('Failed',AiError.fromStorage(cause));}
          try{
            const result=await guardedTransaction.run(guard,async db=>{
              let prepared;try{prepared=await request.prepareStart(db,sql,policy);}catch(cause){if(!(cause instanceof PromotionError))throw cause;return{value:{Err:cause},unknown:false};}
              let insertError;try{await request.insertStart(db,sql,prepared);}catch(cause){insertError=cause;}
              const unknown=db.inTransaction;
              if(insertError!==undefined)return{value:{Err:new PromotionError('Failed',knowledgeFailure.nativeAi(statementError(AiError.fromKnowledge(insertError),'start',key,prepared.snapshot.id,unknown)))},unknown};
              // Capture the first source observation on the same guard after the persisted start.
              let initial:StartedAlgorithm['initial'];try{await request.prepareRows(db,sql,policy);initial={Ok:undefined};}catch(cause){if(!(cause instanceof PromotionError))throw cause;initial={Err:cause};}
              return{value:{Ok:{id:prepared.snapshot.id,initial}},unknown};
            });
            if('Err'in result)throw result.Err;return result.Ok;
          }finally{await guard.close();}
        },()=>mutationError(null,'worker','unknown',key,null));
        break;
      }catch(cause){if(!(cause instanceof PromotionError))throw cause;if(cause.kind==='Failed')throw commandError(cause.error,key);const [ordinal,input]=NativeKnowledgePolicy.pause(cause);await algorithmRule(self,key,policy,ordinal,input);}
    }
    const runId=started.id;let count:bigint;
    try{count=await algorithmResults(self,store,key,request,started,sql,policy);}catch(cause){
      if(!(cause instanceof NativeHostError))throw cause;
      // Original best effort failed marker for a known result failure; unknown settlement suppresses this write.
      if(cause.conceptAlgorithm?.outcome!=='unknown'){
        const cleanup=new OwnedTask(async()=>{let guard;try{guard=await store.connection();}catch{return;}try{await algorithmRuns.fail(guard.raw,sql,runId);}finally{await guard.close();}});
        try{await cleanup.take();}catch{}
      }
      attachRun(cause,runId,'validation');throw cause;
    }
    try{return await worker(async()=>{
      let guard;try{guard=await store.connection();}catch(cause){throw commandError(AiError.fromStorage(cause),key);}
      try{
        const result=await guardedTransaction.run(guard,async db=>{
          let failure;try{await algorithmRuns.finish(db,sql,runId,count);}catch(cause){failure=cause;}
          const unknown=db.inTransaction;
          return{value:failure===undefined?{Ok:undefined}:{Err:statementError(AiError.fromKnowledge(failure),'finish',key,runId,unknown)},unknown};
        });
        if('Err'in result)throw result.Err;
        try{return await algorithmRuns.get(guard.raw,sql,runId);}catch(cause){throw mutationError(AiError.fromKnowledge(cause),'postcommit-read','committed',key,null);}
      }finally{await guard.close();}
    },()=>mutationError(null,'worker','unknown',key,null));}catch(cause){if(cause instanceof NativeHostError)attachRun(cause,runId,'finish');throw cause;}
  }finally{lifetime.release();}
}
async function algorithmResults(self:LiteratureTraceService,store:AppStore,key:string,request:AlgorithmRequest,started:StartedAlgorithm,sql:KnowledgeSql,policy:NativeKnowledgePolicy):Promise<bigint>{
  if('Err'in started.initial){const error=started.initial.Err;if(error.kind==='Failed')throw commandError(error.error,key);await algorithmRule(self,key,policy,...error.need);}
  for(;;){
    self.available();
    try{return await worker(async()=>{
      let guard;try{guard=await store.connection();}catch(cause){throw new PromotionError('Failed',AiError.fromStorage(cause));}
      try{
        const rows=await request.prepareRows(guard.raw,sql,policy);
        const result=await guardedTransaction.runMut(guard,async db=>{
          let tx;try{tx=await OwnedTransaction.begin(db);}catch(cause){return{value:{Err:new PromotionError('Failed',AiError.fromDatabase(cause))},unknown:false};}
          try{
            let outcome:Outcome<bigint,Flow<AiError,never>>;try{outcome={ok:true,value:await rows.write(db,sql,started.id)};}catch(cause){outcome={ok:false,error:Flow.original(AiError.fromKnowledge(cause))};}
            const settled=await settleWith(tx,outcome,'write',true,true,AiError.fromDatabase,()=>new AiError('TemporaryUnavailable'));
            try{return{value:{Ok:confirmWith(db,settled,true,()=>new AiError('TemporaryUnavailable'))},unknown:false};}catch(cause){
              if(!(cause instanceof BoundaryError))throw cause;if(cause.kind==='pause')throw new Error('infallible algorithm result write cannot pause');const failure=cause.failure;
              return{value:{Err:new PromotionError('Failed',knowledgeFailure.nativeAi(mutationError(failure.failure.error,failure.phase,failure.outcome,key,failure.rollbackError)))},unknown:failure.needsRecovery()};
            }
          }finally{await tx[Symbol.asyncDispose]();}
        });
        if('Err'in result)throw result.Err;return result.Ok;
      }finally{await guard.close();}
    },()=>mutationError(null,'worker','unknown',key,null));}catch(cause){if(!(cause instanceof PromotionError))throw cause;if(cause.kind==='Failed')throw commandError(cause.error,key);const [ordinal,input]=NativeKnowledgePolicy.pause(cause);await algorithmRule(self,key,policy,ordinal,input);}
  }
}
export async function conceptAlgorithmRun(self:LiteratureTraceService,store:AppStore,key:string,runId:string):Promise<ConceptAlgorithmRun>{
  self.available();const lifetime=await self.doiOperations.read();try{
    const sql=await algorithmSql(self,key,false);
    // The original command opens/drops its store before validating the requested ID.
    try{await worker(async()=>{let guard;try{guard=await store.connection();}catch(cause){throw AiError.fromStorage(cause);}await guard.close();},()=>LiteratureTraceService.error('worker_unavailable','算法读取工作线程不可用。'));}catch(cause){if(cause instanceof AiError)throw commandError(cause,key);throw cause;}
    const policy=new NativeKnowledgePolicy(null,'算法运行读取来源已变化。');
    await algorithmRule(self,key,policy,0n,{kind:'algorithmId',purpose:'run',isEmpty:rustTrim(runId)==='',bytes:BigInt(Buffer.byteLength(runId))});
    try{return await worker(async()=>{
      let guard;try{guard=await store.connection();}catch(cause){throw AiError.fromStorage(cause);}
      try{try{evolution.validateRunId(policy,runId);}catch(cause){if(!(cause instanceof PromotionError))throw cause;throw cause.kind==='Failed'?cause.detail:new AiError('TemporaryUnavailable');}try{return await algorithmRuns.get(guard.raw,sql,rustTrim(runId));}catch(cause){throw AiError.fromKnowledge(cause);}}finally{await guard.close();}
    },()=>LiteratureTraceService.error('worker_unavailable','算法读取工作线程不可用。'));}catch(cause){if(cause instanceof AiError)throw commandError(cause,key);throw cause;}
  }finally{lifetime.release();}
}
export async function algorithmSql(self:LiteratureTraceService,key:string,withFoundations:boolean):Promise<KnowledgeSql>{return worker(async()=>{const accepted=await package_.acceptAnalysisWorkflow(self.catalog,key);await package_.acceptConcepts(self.catalog,key);try{return await(withFoundations?KnowledgeSql.loadFoundations(self.catalog,accepted):KnowledgeSql.loadAlgorithm(self.catalog,accepted));}catch(cause){throw traceRuntimeError(cause).package(key);}},()=>LiteratureTraceService.error('worker_unavailable','算法资源工作线程不可用。'));}
async function algorithmRule(self:LiteratureTraceService,key:string,policy:NativeKnowledgePolicy,ordinal:bigint,input:KnowledgeValidationInputV1){const[decision,origin]=await self.analysisWorkflowDecision(key,{kind:'knowledgeValidation',ordinal,input:structuredClone(input)});if(decision.kind!=='knowledgeValidation')throw commandError(identified('plugin_host_response_mismatch','概念算法校验种类不匹配。',origin),key);policy.remember(input,decision.decision,origin);}
function commandError(error:AiError,key:string){return knowledgeFailure.commandError('ConceptAlgorithm',error,key);}
function mutationError(error:AiError|null,phase:string,outcome:HbsOutcome,key:string,rollback:SafeDatabaseError|null){return knowledgeFailure.mutationError('ConceptAlgorithm',error,phase,outcome,key,rollback);}
function attachRun(failure:NativeHostError,runId:string,phase:string){failure.conceptAlgorithm??={phase,outcome:'notStarted',objectId:null,revision:null,databaseError:null,rollbackError:null};failure.conceptAlgorithm.objectId=runId;}
function statementError(error:AiError,phase:string,key:string,runId:string,unknown:boolean){const failure=mutationError(error,phase,unknown?'unknown':'notStarted',key,null);if(!unknown){failure.conceptAlgorithm!.outcome='statementFailed';failure.message='概念算法语句执行失败，请按原运行ID核对已保存记录和结果。';}attachRun(failure,runId,phase);return failure;}
