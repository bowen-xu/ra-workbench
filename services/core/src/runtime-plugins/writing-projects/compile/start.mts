// Original core/runtime_plugins/writing_projects/compile/start.rs, Workbench c54f796.
import type {AppStore} from '../../../storage/app-store.mts';
import type {AppHandle} from '../../../runtime/app-handle.mts';
import type {CompileManager} from '../../../compile-activity.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import {StorageError} from '../../../storage/error.mts';
import {DataError} from '../../../data-interface/error.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {NativeHostError,NativeProfile,type NativePreviewService,type ProjectOperation} from '../../native/index.mts';
import {accept} from '../../native/package.mts';
import {RuntimePluginError,type RuntimePluginCatalog} from '../../index.mts';
import type {CompileRun,CompileOptions,LatexToolchainInfo} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {Binding} from '../context.mts';
import {dataFailure,failure} from '../index.mts';
import {ProjectReadResources} from '../resources.mts';
import type {Domain} from './domain.mts';
import type {Sql} from './resources.mts';
import * as repository from './repository.mts';
import * as execution from './execution.mts';
import * as read from './read.mts';
function pluginError(cause:unknown):PluginDataError{if(!(cause instanceof PluginDataError))throw cause;return cause;}
async function create(store:AppStore,domain:Domain,sql:Sql,manuscriptId:string,engine:string):Promise<readonly[CompileRun,string]>{
 const package_=await accept(domain.binding.catalog,domain.binding.packageKey,NativeProfile.WritingProjects);let project;
 try{project=await ProjectReadResources.load(domain.binding.catalog,package_);}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;throw failure(cause.code,cause.message,domain.binding.packageKey);}
 const id=manuscriptId.trim();let rows;{await using db=await read.connection(store,domain);try{rows=await project.get(db.raw,id);}catch(cause){throw dataFailure(pluginError(cause));}}
 const decision=await domain.decide({kind:'getProject',manuscriptId:id,rows});if(decision.kind==='rejected')throw domain.error(WritingError.fromProject(decision.reason));if(decision.kind!=='project'||decision.manuscript.id!==id)throw domain.mismatch();
 let run;{await using db=await read.connection(store,domain);try{await project.recheck(db.raw,id,rows);}catch(cause){throw dataFailure(pluginError(cause));}try{run=await repository.createRun(sql,db.raw,id,engine);}catch(cause){throw domain.error(cause);}}
 return [run,decision.manuscript.rootPath];
}
interface CompileJob{run:CompileRun;root:string;options:CompileOptions;toolchain:LatexToolchainInfo}
async function execute(store:AppStore,domain:Domain,sql:Sql,job:CompileJob,cancellation:import('./process.mts').Cancellation,operation:ProjectOperation):Promise<void>{
 {using regeneration=operation.clone();await domain.regenerate(store.clone(),job.run.manuscriptId,regeneration);}
 let prepared;try{prepared=await execution.prepare(store,sql,job.run.id,job.run.manuscriptId,job.root,job.toolchain);}catch(cause){throw domain.error(cause);}
 const engine=await domain.call({phase:'engineArgument',engine:job.run.engine});if(engine.kind!=='engineArgument')throw domain.mismatch();const flags=await domain.call({phase:'flags',options:job.options});if(flags.kind!=='flags')throw domain.mismatch();
 let launched;try{launched=await execution.launch(prepared,job.options,job.toolchain,engine.argument,flags.flags,cancellation);}catch(cause){throw domain.error(cause);}
 const completion=await domain.call({phase:'completion',state:launched.state(),successful:launched.successful(),rawOutput:launched.rawOutput});if(completion.kind!=='completion')throw domain.mismatch();
 try{await execution.finish(store,sql,prepared,launched,{status:completion.status,diagnostics:completion.diagnostics},job.toolchain);}catch(cause){throw domain.error(cause);}
}
/** Original if-let connection and ignored Result; unknown unwinds remain task failures. */
async function recordFailure(store:AppStore,sql:Sql,id:string,error:NativeHostError):Promise<void>{
 let db;try{db=await store.connection();}catch(cause){if(cause instanceof StorageError||cause instanceof DataError)return;throw cause;}
 await using guard=db;try{await repository.failInternal(sql,guard.raw,id,String(error));}catch(cause){if(!(cause instanceof WritingError))throw cause;}
}
async function runJob(store:AppStore,domain:Domain,sql:Sql,manager:CompileManager,job:CompileJob,cancellation:import('./process.mts').Cancellation,operation:ProjectOperation):Promise<void>{
 using lifetime=operation;try{await execute(store,domain,sql,job,cancellation,operation);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;await recordFailure(store,sql,job.run.id,cause);}await manager.finish(job.run.id);
}
function spawnCompile(store:AppStore,domain:Domain,sql:Sql,manager:CompileManager,job:CompileJob,cancellation:import('./process.mts').Cancellation,operation:ProjectOperation):void{
 const lifetime=operation.clone();void runJob(store,domain,sql,manager,job,cancellation,lifetime).catch(()=>{process.stderr.write('writing_compile_worker_unwind: '+job.run.id+'\n');});
}
export function start(store:AppStore,binding:Binding,manager:CompileManager,manuscriptId:string,engine:string,options:CompileOptions|null):Promise<CompileRun>{
 return read.taskWithOperation(store,binding,async(store,domain,sql,operation)=>{
  if((await domain.call({phase:'validateEngine',engine})).kind!=='accepted')throw domain.mismatch();const toolchain=await read.detect(store,domain);if((await domain.call({phase:'validateToolchain',engine,toolchain})).kind!=='accepted')throw domain.mismatch();
  const [run,root]=await create(store,domain,sql,manuscriptId,engine);let cancellation;
  try{cancellation=await manager.register(run.id,run.manuscriptId);}catch(cause){if(!(cause instanceof WritingError))throw cause;await using db=await read.connection(store,domain);try{await repository.failInternal(sql,db.raw,run.id,String(cause));}catch(error){throw domain.error(error);}throw domain.error(cause);}
  const job:CompileJob={run,root,options:options??{draft:false,stopOnFirstError:false,fromScratch:false},toolchain};spawnCompile(store,domain,sql,manager,job,cancellation,operation);return run;
 });
}
export function startRuntimeManuscriptCompile(store:AppStore,app:AppHandle,key:string,id:string,engine:string,options:CompileOptions|null){const binding=new Binding(app.state<NativePreviewService>('NativePreviewService'),app.state<RuntimePluginCatalog>('RuntimePluginCatalog'),key);return start(store.clone(),binding,app.state<CompileManager>('CompileManager'),id,engine,options);}
