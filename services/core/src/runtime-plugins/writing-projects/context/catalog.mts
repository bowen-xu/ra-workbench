// Original core/runtime_plugins/writing_projects/context/catalog.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import {readOnConnection,field,type PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {ContextCatalogReadError,type ContextCatalogFailure,type ManuscriptCatalogReader} from '../../../agent/context-catalog.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import type {Binding} from '../context.mts';
import {accept} from '../../native/package.mts';
import {NativeProfile} from '../../native/index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
const MESSAGE='写作上下文目录来源不可用。';
export function contextCatalogResources(binding:Binding){return binding.loadContextResources(ManuscriptCatalogResources.load);}
export class ManuscriptCatalogResources implements ManuscriptCatalogReader {
  private constructor(private readonly manuscripts:AcceptedDataResource,private readonly paths:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ManuscriptCatalogResources>{const load=async(name:string,hash:string,columns:number)=>{const id=`writing.projects.context-${name}`;try{return await AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-context-${name}.v1.sql`,{id,version:1,sha256:hash,access:'read',parameters:[field('String')],columns:Array.from({length:columns},()=>field('String'))});}catch(cause){throw failure((cause as {code:string}).code,package_.packageKey,'resource',id);}};return new ManuscriptCatalogResources(await load('catalog','c77e7be91f8b3000f557c2b15f3fb9040d774529a544ec16c4375ba5bf8c1e79',2),await load('text-paths','cb8b873ae172e0f1e03cac1c938aa386d2620ec01dbd6b4efb19150d2080c748',1));}
  private async read(resource:AcceptedDataResource,db:Connection,key:string,columns:number):Promise<readonly (readonly DataValue[])[]>{try{return (await readOnConnection(db,resource,{id:resource.grant().id,version:1,arguments:[{kind:'text',value:key}]},'all',Array.from({length:columns},()=> 'String'))).rows;}catch(cause){throw dataFailure(cause as PluginDataError);}}
  private shape(resource:AcceptedDataResource){return failure('plugin_data_result_incompatible',resource.packageKey(),'read',resource.grant().id);}
  async searchManuscripts(db:Connection,query:string):Promise<readonly (readonly[string,string])[]>{return (await this.read(this.manuscripts,db,query,2)).map(row=>{if(row.length!==2||row[0]?.kind!=='text'||row[1]?.kind!=='text')throw this.shape(this.manuscripts);return [row[0].value,row[1].value] as const;});}
  async listTextPaths(db:Connection,manuscript:string):Promise<string[]>{return (await this.read(this.paths,db,manuscript,1)).map(row=>{if(row.length!==1||row[0]?.kind!=='text')throw this.shape(this.paths);return row[0].value;});}
}
export function failure(code:string,key:string,phase:string,resourceId:string|null):ContextCatalogReadError {return new ContextCatalogReadError('Native',{code,message:MESSAGE,packageKey:key,phase,safeCause:code,resourceId,resourceVersion:resourceId===null?null:1,sqliteCode:null,sqliteExtendedCode:null} satisfies ContextCatalogFailure);}
function dataFailure(error:PluginDataError):ContextCatalogReadError{return new ContextCatalogReadError('Native',{code:error.code,message:MESSAGE,packageKey:error.packageKey,phase:'read',safeCause:error.safeCause,resourceId:error.resourceId,resourceVersion:error.resourceVersion,sqliteCode:error.sqliteCode??null,sqliteExtendedCode:error.sqliteExtendedCode??null} satisfies ContextCatalogFailure);}

export async function loadContextResources<T>(binding:Binding,load:(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage)=>Promise<T>):Promise<T>{let operation;try{operation=await binding.service.projectOperation(binding.packageKey);}catch(cause){throw failure((cause as {code:string}).code,binding.packageKey,'admission',null);}await using lifetime=operation;let package_;try{package_=await accept(binding.catalog,binding.packageKey,NativeProfile.WritingProjects);}catch(cause){throw failure((cause as {code:string}).code,binding.packageKey,'admission',null);}return load(binding.catalog,package_);}
