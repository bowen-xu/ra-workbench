// Original core/runtime_plugins/writing_projects/files/catalog_query.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {AppStore} from '../../../storage/app-store.mts';
import {NotesError} from '../../../notes/error.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import {NativeHostError,NativeProfile,type NativePreviewService} from '../../native/index.mts';
import {accept} from '../../native/package.mts';
import type {PageCatalogQuery} from '@research-assistant/workbench-backend-sdk/note-catalog-query';
import type {CatalogPage,QueryProblem,QueryInput,QueryDecision} from '@research-assistant/workbench-backend-sdk/writing-catalog-query';
import {failure} from '../index.mts';
import {QuerySql} from './catalog-query/resources.mts';
import {captureOwned} from './catalog-query/transaction.mts';
export {QuerySql};export {capture} from './catalog-query/read.mts';
export function notesProblem(problem:QueryProblem):NotesError{return problem.kind==='invalidInput'?new NotesError('InvalidInput',problem.cause):problem.kind==='indexFailed'?new NotesError('IndexFailed',problem.cause):new NotesError('CatalogChanged',{currentRevision:problem.currentRevision});}
function rejected(problem:QueryProblem,key:string):NativeHostError{const code=problem.kind==='invalidInput'?'invalid_input':problem.kind==='indexFailed'?'index_failed':'revision_conflict',error=failure(code,String(notesProblem(problem)),key);error.currentRevision=problem.kind==='catalogChanged'?problem.currentRevision:null;return error;}
class Origin{constructor(readonly instanceId:string,readonly requestId:string){}attach(error:NativeHostError){error.instanceId=this.instanceId;error.requestId=this.requestId;return error;}}
async function decide(service:NativePreviewService,key:string,input:QueryInput):Promise<readonly[QueryDecision,Origin]>{const decided=await service.projectDecision(key,{kind:'catalogQuery',input}),origin=new Origin(decided.instanceId,decided.requestId);if(decided.output.decision.kind!=='catalogQuery')throw origin.attach(failure('plugin_host_response_mismatch','写作笔记目录查询决策种类不匹配。',key));return [decided.output.decision.decision,origin];}
export function queryRuntimeWritingNoteCatalog(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,query:PageCatalogQuery){return queryCatalog(store.clone(),service,catalog,key,query);}
export async function queryCatalog(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,query:PageCatalogQuery):Promise<CatalogPage>{const operationId=randomUUID();const accepted=(async()=>{using operation=await service.projectOperation(key);let [decision,origin]=await decide(service,key,{kind:'prepare',query});let plan;if(decision.kind==='prepared'&&isDeepStrictEqual(decision.plan.query,query)&&decision.plan.limit>=1&&decision.plan.limit<=200&&decision.plan.terms.length<=32&&['active','archived'].includes(decision.plan.status))plan=decision.plan;else if(decision.kind==='rejected')throw origin.attach(rejected(decision.problem,key));else throw origin.attach(failure('plugin_host_response_mismatch','写作笔记查询准备与原请求不匹配。',key));let captured;try{const package_=accept(catalog,key,NativeProfile.WritingProjects);let sql;try{sql=await QuerySql.load(catalog,package_);}catch(cause){const error=cause as {code:string;message:string};throw failure(error.code,error.message,key);}captured=await captureOwned(store,sql,plan,key);}catch(cause){throw origin.attach(cause as NativeHostError);}[decision,origin]=await decide(service,key,{kind:'project',plan,snapshot:captured});if(decision.kind==='page')return decision.page;if(decision.kind==='rejected')throw origin.attach(rejected(decision.problem,key));throw origin.attach(failure('plugin_host_response_mismatch','写作笔记目录查询未返回页面或原领域拒绝。',key));})();try{return await accepted;}catch(cause){const error=cause as NativeHostError;error.operationId=operationId;throw error;}}
