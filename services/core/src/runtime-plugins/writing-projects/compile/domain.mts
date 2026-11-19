// Original core/runtime_plugins/writing_projects/compile/domain.rs, Workbench c54f796.
import type {AppStore} from '../../../storage/app-store.mts';
import type {Input,Decision,CompileRun} from '@research-assistant/workbench-backend-sdk/writing-compile';
import type {Input as ProjectInput,Decision as ProjectDecision} from '@research-assistant/workbench-backend-sdk/writing-project';
import {WritingError} from '../../../agent/writing-error.mts';
import {NativeProfile,type ProjectOperation} from '../../native/index.mts';
import {accept} from '../../native/package.mts';
import {StorageError} from '../../../storage/error.mts';
import {TextFileError} from '../../../scoped-text-files.mts';
import {RuntimePluginError} from '../../index.mts';
import type {Binding} from '../context.mts';
import {failure,sqlError} from '../index.mts';
import {operateFilesWithOperation} from '../files.mts';
import {Sql} from './resources.mts';
export class Domain {
  private last:readonly[string,string]|null=null;
  constructor(readonly binding:Binding){}
  async resources():Promise<Sql>{const package_=accept(this.binding.catalog,this.binding.packageKey,NativeProfile.WritingProjects);try{return await Sql.load(this.binding.catalog,package_);}catch(cause){if(!(cause instanceof RuntimePluginError))throw cause;throw failure(cause.code,cause.message,this.binding.packageKey);}}
  async call(input:Input):Promise<Decision>{const decision=await this.decide({kind:'compile',input});if(decision.kind!=='compile')throw this.mismatch();if(decision.decision.kind==='rejected')throw this.error(new WritingError(({invalidPath:'InvalidPath',synctexNoResult:'SynctexNoResult',invalidEngine:'InvalidEngine',toolchainUnavailable:'ToolchainUnavailable'} as const)[decision.decision.reason]));return decision.decision;}
  async decide(input:ProjectInput):Promise<ProjectDecision>{const decided=await this.binding.service.projectDecision(this.binding.packageKey,input);this.last=[decided.instanceId,decided.requestId];return decided.output.decision;}
  async regenerate(store:AppStore,manuscriptId:string,operation:ProjectOperation):Promise<void>{const result=await operateFilesWithOperation(store,this.binding.service,this.binding.catalog,this.binding.packageKey,manuscriptId,{kind:'Bibliography',call:{kind:'Regenerate'}},operation);if(result.kind!=='BibliographyStatus')throw this.mismatch();}
  operation(){return this.binding.service.projectOperation(this.binding.packageKey);}
  async run(run:CompileRun):Promise<CompileRun>{const decision=await this.call({phase:'projectRun',run});if(decision.kind!=='run')throw this.mismatch();return decision.run;}
  error(cause:unknown){if(cause instanceof StorageError)cause=new WritingError('Storage',cause);else if(cause instanceof TextFileError)cause=WritingError.fromTextFile(cause);else if(cause instanceof Error&&'errno' in cause&&typeof cause.errno==='number'&&'code' in cause&&typeof cause.code==='string'&&cause.code.startsWith('SQLITE_'))cause=new WritingError('Database',cause);if(!(cause instanceof WritingError))throw cause;const error=cause.kind==='Database'?sqlError(this.binding.packageKey,'compile',cause.cause):failure(cause.code(),String(cause),this.binding.packageKey);if(this.last){error.instanceId=this.last[0];error.requestId=this.last[1];}return error;}
  mismatch(){const error=failure('plugin_host_response_mismatch','写作编译结果与本次阶段不匹配。',this.binding.packageKey);if(this.last){error.instanceId=this.last[0];error.requestId=this.last[1];}return error;}
}
