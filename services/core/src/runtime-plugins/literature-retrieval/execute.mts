import {StorageError} from '../../storage/error.mts';
// Original retrieval stage order over real providers/vectors and fixed SQL; all Native consumes recheck the full live prefix.
import {randomUUID} from 'node:crypto';
import type {ConceptRetrievalDecisionV1 as Decision,ConceptRetrievalInputV1 as Input,ConceptRetrievalPreview,ConceptRetrievalPreviewDraft,VectorTargetV1} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import {EmbeddingCallError,type EmbeddingAccess,type PreparedEmbedding} from '../../ai/embedding.mts';
import type {CancellationSignal} from '../../ai/provider/cancellation.mts';
import {ConceptRetrievalError as E,SemanticIndexError} from '../../ai/knowledge-contracts.mts';
import type {DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import * as guardedTransaction from '../../data-interface/guarded-transaction.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {VectorAccess,type SemanticVectorSearchHit} from '../../semantic-engine/index.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {OwnedTask} from '../native/owned-task.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {ReadSet,RetrievalResources} from './resources.mts';
import {Error} from './failure.mts';
import * as capture from './capture.mts';
import * as persist from './persist.mts';
interface Progress{trace:string|null;leaseReleaseConfirmed:boolean|null;traceWriteStarted:boolean}
type Result<T>={Ok:T}|{Err:Error};
type Reply=readonly[Decision,DecisionOrigin];
export class State{
  reads=new ReadSet();leaseReleaseConfirmed:boolean|null=null;traceWriteStarted=false;
  constructor(readonly store:AppStore,readonly resources:RetrievalResources,readonly trace:string,readonly paper:string|null,readonly query:string,readonly fts:string,readonly querySha256:string){}
  async read<T>(operation:(db:Connection,state:State)=>Promise<T>):Promise<Result<T>>{
    const task=new OwnedTask(async()=>{let guard;try{guard=await this.store.connection();}catch(cause){if(!(cause instanceof StorageError))throw cause;return{Err:new Error('Original',new E('Storage',cause))} as const;}
      try{const value=await guardedTransaction.runMut(guard,async db=>{if(db.inTransaction)return{value:{Err:new Error('Unsettled')} as Result<T>,unknown:true};let result:Result<T>;try{result={Ok:await operation(db,this)};}catch(cause){if(!(cause instanceof Error)&&!(cause instanceof E)&&!(cause instanceof EmbeddingCallError)&&!(cause instanceof PluginDataError))throw cause;result={Err:Error.from(cause)};}return{value:result,unknown:db.inTransaction||'Err'in result&&result.Err.kind==='Boundary'&&result.Err.boundary.needsRecovery()};});return{Ok:value} as const;
      }finally{await guard.close();}});
    let outer;try{outer=await task.take();}catch{throw new Error('Unsettled');}if('Err'in outer)throw outer.Err;return outer.Ok;
  }
  async release(){const result=await this.read(async(db,state)=>{await state.resources.execute(db,'lease-release',[state.trace]);state.leaseReleaseConfirmed=true;});unwrap(result);}
}
function unwrap<T>(result:Result<T>):T{if('Err'in result)throw result.Err;return result.Ok;}
export async function consume(db:Connection,state:State,reply:Reply){try{await state.resources.recheck(db,state.reads);}catch(cause){throw new Error('Data',cause);}return checked(reply);}
function checked(reply:Reply):Reply{const[decision,origin]=reply;if(decision.stage==='rejected')throw new Error('Rejected',{message:decision.message,origin});return reply;}
async function rule(service:LiteratureTraceService,key:string,input:Input):Promise<Reply>{try{return await service.conceptRetrievalRule(key,input);}catch(cause){throw Error.from(cause);}}
export async function preview(service:LiteratureTraceService,store:AppStore,key:string,embedding:EmbeddingAccess,draft:ConceptRetrievalPreviewDraft,signal:CancellationSignal):Promise<ConceptRetrievalPreview>{const client=draft.clientRequestId,progress:Progress={trace:null,leaseReleaseConfirmed:null,traceWriteStarted:false};try{return await run(service,store,key,embedding,draft,signal,progress);}catch(cause){if(!(cause instanceof Error))throw cause;const unknown=cause.kind==='Unsettled',wire=cause.intoWire(client,progress.trace,'execution','notStarted');if(!unknown){if(progress.leaseReleaseConfirmed!==null)wire.leaseReleaseConfirmed=progress.leaseReleaseConfirmed;wire.traceWriteStarted=progress.traceWriteStarted;}throw wire;}}
async function run(service:LiteratureTraceService,store:AppStore,key:string,embedding:EmbeddingAccess,draft:ConceptRetrievalPreviewDraft,signal:CancellationSignal,progress:Progress):Promise<ConceptRetrievalPreview>{
  const paper=draft.paperId,[query,queryOrigin]=checked(await rule(service,key,{stage:'validateDraft',draft}));if(query.stage!=='query')throw mismatch(queryOrigin);const trace=randomUUID();progress.trace=trace;let resources;try{resources=await service.conceptRetrievalResources(key);}catch(cause){throw Error.from(cause);}const state=new State(store,resources,trace,paper,query.query,query.fts_query,query.query_sha256);
  let paperReply:Reply|null=null;if(state.paper!==null){const exists=unwrap(await state.read((db,state)=>capture.paper(db,state.resources,state.reads,state.paper!)));paperReply=await rule(service,key,{stage:'validatePaper',exists});}
  const preparation=await state.read(async(db,state)=>{if(paperReply!==null){const[decision,origin]=await consume(db,state,paperReply);if(decision.stage!=='paperValidated')throw mismatch(origin);}const prepared=await embedding.prepareIn(db),lexicalIds=await capture.lexical(db,state.resources,state.reads,state.fts),target=await capture.vectorTarget(db,state.resources,state.reads,prepared.modelId());if(target!==null){await state.resources.execute(db,'lease-insert',[`retrieval-${state.trace}`,target.indexGenerationId,state.trace]);state.leaseReleaseConfirmed=false;}state.reads=new ReadSet();return[prepared,lexicalIds,target] as const;});progress.leaseReleaseConfirmed=state.leaseReleaseConfirmed;const[prepared,lexicalIds,target]=unwrap(preparation);
  if(signal.isCancelled()){await state.release();progress.leaseReleaseConfirmed=true;throw new Error('Original',new E('Canceled'));}
  if(target===null){await state.release();progress.leaseReleaseConfirmed=true;throw new Error('Original',new E('SemanticIndex',new SemanticIndexError('EngineOperation','active_generation_missing')));}
  let hits;try{hits=await search(state.store,prepared,state.query,target,signal);}catch(cause){await state.release();progress.leaseReleaseConfirmed=true;throw cause;}
  if(signal.isCancelled()){await state.release();progress.leaseReleaseConfirmed=true;throw new Error('Original',new E('Canceled'));}
  const vectorResult=await state.read(async(db,state)=>{await state.resources.execute(db,'lease-release',[state.trace]);state.leaseReleaseConfirmed=true;return capture.vectorHits(db,state.resources,state.reads,target,hits);});progress.leaseReleaseConfirmed=state.leaseReleaseConfirmed;const vectors=unwrap(vectorResult);
  const ranked=await rule(service,key,{stage:'rankCandidates',lexical_ids:lexicalIds,vector_hits:vectors}),candidates=unwrap(await state.read(async(db,state)=>{const[decision,origin]=await consume(db,state,ranked);if(decision.stage!=='candidates')throw mismatch(origin);return capture.identities(db,state.resources,state.reads,decision.candidates);}));
  const selected=await rule(service,key,{stage:'selectSeeds',candidates}),[seeds,seedIds,graph]=unwrap(await state.read(async(db,state)=>{const[decision,origin]=await consume(db,state,selected);if(decision.stage!=='seeds')throw mismatch(origin);const seeds=decision.seeds,ids=seeds.map(seed=>seed.conceptId),edges=await capture.graph(db,state.resources,state.reads,ids);return[seeds,ids,edges] as const;}));
  const projected=await rule(service,key,{stage:'projectGraph',seed_ids:seedIds,edges:graph}),[edges,definitions,usages]=unwrap(await state.read(async(db,state)=>{const[decision,origin]=await consume(db,state,projected);if(decision.stage!=='graph')throw mismatch(origin);const[definitions,usages]=await capture.sources(db,state.resources,state.reads,decision.concept_ids);return[decision.edges,definitions,usages] as const;}));
  const sources=await rule(service,key,{stage:'projectSources',paper_id:state.paper,seeds,edges,definitions,usages}),publication=await state.read(async(db,state)=>{const[decision,origin]=await consume(db,state,sources);if(decision.stage!=='trace')throw mismatch(origin);return persist.publish(db,state.resources,{traceId:state.trace,paperId:state.paper,querySha256:state.querySha256,target,seeds,edges,sources:decision.sources,contextText:decision.context_text,contextSha256:decision.context_sha256,configJson:decision.config_json,selectedSourceCount:decision.selected_source_count,externalPaperCount:decision.external_paper_count},state);});progress.traceWriteStarted=state.traceWriteStarted;return unwrap(publication);
}
async function search(store:AppStore,prepared:PreparedEmbedding,query:string,target:VectorTargetV1,signal:CancellationSignal):Promise<readonly SemanticVectorSearchHit[]>{if(prepared.modelId()!==target.modelId)throw new Error('Original',new E('Provider'));let response;try{response=await prepared.embed([query],target.dimension,signal);}catch(cause){throw Error.from(cause);}if(response.modelId!==target.modelId)throw new Error('Original',new E('Provider'));const vector=response.vectors[0];if(vector===undefined)throw new Error('Original',new E('Provider'));let vectors;try{vectors=await new VectorAccess(store.semanticIndexDirectory()).open(target.relativeDatabasePath,'accepted_concepts',target.dimension);}catch(cause){throw Error.from(SemanticIndexError.fromVector(cause));}try{return await vectors.search(vector,24n);}catch(cause){throw Error.from(SemanticIndexError.fromVector(cause));}}
function mismatch(origin:DecisionOrigin){const error=NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','检索准备结果阶段与原输入不匹配。');error.packageKey=origin.packageKey;error.instanceId=origin.instanceId;error.requestId=origin.nativeRequestId;return new Error('Native',error);}
