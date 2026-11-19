// Original core/runtime_plugins/writing_projects/context/catalog.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import {readOnConnection,field,PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {ContextCatalogReadError,ContextCatalogFailure,type ManuscriptCatalogReader} from '../../../agent/context-catalog.mts';
import {RuntimePluginError,type RuntimePluginCatalog,type RuntimePluginPackage} from '../../index.mts';
import type {Binding} from '../context.mts';
import {accept} from '../../native/package.mts';
import {NativeHostError,NativeProfile} from '../../native/index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
const MESSAGE='写作上下文目录来源不可用。';
export function contextCatalogResources(binding:Binding){return binding.loadContextResources(ManuscriptCatalogResources.load);}
export class ManuscriptCatalogResources implements ManuscriptCatalogReader {
  private constructor(private readonly manuscripts:AcceptedDataResource,private readonly paths:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ManuscriptCatalogResources>{const load=async(name:string,hash:string,columns:number)=>{const id=`writing.projects.context-${name}`;try{return await AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-context-${name}.v1.sql`,{id,version:1,sha256:hash,access:'read',parameters:[field('String')],columns:Array.from({length:columns},()=>field('String'))});}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;throw failure(cause.code,package_.packageKey,'resource',id);}};return new ManuscriptCatalogResources(await load('catalog','c77e7be91f8b3000f557c2b15f3fb9040d774529a544ec16c4375ba5bf8c1e79',2),await load('text-paths','cb8b873ae172e0f1e03cac1c938aa386d2620ec01dbd6b4efb19150d2080c748',1));}
  private async read(resource:AcceptedDataResource,db:Connection,key:string,columns:number):Promise<readonly (readonly DataValue[])[]>{try{return (await readOnConnection(db,resource,{id:resource.grant().id,version:1,arguments:[{kind:'text',value:key}]},'all',Array.from({length:columns},()=> 'String'))).rows;}catch(cause){if(!(cause instanceof PluginDataError))throw cause;throw dataFailure(cause);}}
  private shape(resource:AcceptedDataResource){return failure('plugin_data_result_incompatible',resource.packageKey(),'read',resource.grant().id);}
  async searchManuscripts(db:Connection,query:string):Promise<readonly (readonly[string,string])[]>{return (await this.read(this.manuscripts,db,query,2)).map(row=>{if(row.length!==2||row[0]?.kind!=='text'||row[1]?.kind!=='text')throw this.shape(this.manuscripts);return [row[0].value,row[1].value] as const;});}
  async listTextPaths(db:Connection,manuscript:string):Promise<string[]>{return (await this.read(this.paths,db,manuscript,1)).map(row=>{if(row.length!==1||row[0]?.kind!=='text')throw this.shape(this.paths);return row[0].value;});}
}
export function failure(code:string,key:string,phase:string,resourceId:string|null):ContextCatalogReadError {return new ContextCatalogReadError('Native',new ContextCatalogFailure({code,message:MESSAGE,packageKey:key,phase,safeCause:code,resourceId,resourceVersion:resourceId===null?null:1,sqliteCode:null,sqliteExtendedCode:null}));}
function dataFailure(error:PluginDataError):ContextCatalogReadError{return new ContextCatalogReadError('Native',new ContextCatalogFailure({code:error.code,message:MESSAGE,packageKey:error.packageKey,phase:'read',safeCause:error.safeCause,resourceId:error.resourceId,resourceVersion:error.resourceVersion,sqliteCode:error.sqliteCode??null,sqliteExtendedCode:error.sqliteExtendedCode??null}));}

export async function loadContextResources<T>(binding:Binding,load:(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage)=>Promise<T>):Promise<T>{let operation;try{operation=await binding.service.projectOperation(binding.packageKey);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;throw failure(cause.code,binding.packageKey,'admission',null);}await using lifetime=operation;let package_;try{package_=await accept(binding.catalog,binding.packageKey,NativeProfile.WritingProjects);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;throw failure(cause.code,binding.packageKey,'admission',null);}return await load(binding.catalog,package_);}
