// Original core/runtime_plugins/writing_projects/context/scope.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import {RuntimePluginError,type RuntimePluginCatalog,type RuntimePluginPackage} from '../../index.mts';
import {loadText} from '../../data.mts';
import type {WritingScopeReader} from '../../../agent/writing-resources.mts';
import {WritingSubmissionError} from '../../../agent/writing-submission.mts';
import type {ContextCatalogFailure,ContextCatalogReadError} from '../../../agent/context-catalog.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {NativeHostError,NativeProfile} from '../../native/index.mts';
import {FileKindPolicyV1Serde,fileKindPolicyIsTextPath as isTextPath,type FileKindPolicyV1} from '@research-assistant/workbench-backend-sdk/writing-file';
import type {Binding} from '../context.mts';
import {ManuscriptCatalogResources,failure} from './catalog.mts';
export function scopeResources(binding:Binding){return binding.loadContextResources(ScopeResources.load);}
export class ScopeResources implements WritingScopeReader {
  private constructor(private readonly catalog:ManuscriptCatalogResources,private readonly policy:FileKindPolicyV1){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ScopeResources>{const id='writing.projects.file-kinds',invalid=(code:string)=>failure(code,package_.packageKey,'resource',id);let text;try{text=await loadText(catalog,package_,'writing_projects','data/project-file-kinds.v1.json','428e510573de752a11a0839b75a5f6c1f421d22013672f02dd81ca28f01708ea');}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;throw invalid(cause.code);}let policy;try{policy=FileKindPolicyV1Serde.decode(Buffer.from(text));}catch{throw invalid('writing_file_kind_policy_invalid');}if(policy.formatVersion!==1)throw invalid('writing_file_kind_policy_version_incompatible');return new ScopeResources(await ManuscriptCatalogResources.load(catalog,package_),policy);}
  available():void{}
  isTextPath(path:string):boolean{return isTextPath(this.policy,path);}
  listTextPaths(db:Connection,manuscript:string){return this.catalog.listTextPaths(db,manuscript);}
}
export class ScopeResourceResult implements WritingScopeReader {constructor(private readonly result:{ok:true;value:ScopeResources}|{ok:false;error:ContextCatalogReadError}){}private value(){if(!this.result.ok)throw this.result.error;return this.result.value;}available(){this.value().available();}isTextPath(path:string){return this.value().isTextPath(path);}listTextPaths(db:Connection,manuscript:string){return this.value().listTextPaths(db,manuscript);}}
export function intoWritingSubmissionError(error:ContextCatalogFailure):WritingSubmissionError {const native=NativeHostError.forProfile(NativeProfile.WritingProjects,error.code,`${error.message} phase=${error.phase} cause=${error.safeCause}`).package(error.packageKey);if(error.resourceId!==null&&error.resourceVersion!==null){const data=new PluginDataError('writing_scope_source_unavailable',error.message,error.packageKey,error.resourceId,error.resourceVersion,error.phase);data.safeCause=error.safeCause;data.sqliteCode=error.sqliteCode??undefined;data.sqliteExtendedCode=error.sqliteExtendedCode??undefined;native.dataError=data;}return WritingSubmissionError.fromNative(native);}
