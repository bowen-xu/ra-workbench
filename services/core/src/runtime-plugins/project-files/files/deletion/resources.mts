// Original core/runtime_plugins/project_files/files/deletion/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../../storage/connection.mts';
import {field,readOnConnection,writeIn,PluginDataError} from '../../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {AcceptedDataResource} from '../../../data.mts';
import type {DataAccess,DataField} from '@research-assistant/workbench-backend-sdk/data';
import {dataFailure,failure} from '../../index.mts';
import {NativeHostError} from '../../../native/index.mts';
import {coreReferenceKeepers,type ReferenceKeeper} from '../../../../agent/repository/record-references.mts';
function pluginError(cause:unknown):PluginDataError{if(!(cause instanceof PluginDataError))throw cause;return cause;}
export class DeletionResources {
  private constructor(private readonly activeResource:AcceptedDataResource,private readonly deleteResource:AcceptedDataResource,private readonly keepers:readonly ReferenceKeeper[]){}
  /** A schema without the Core owners of referring rows, such as a fixture, names its own keepers. */
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage,keepers:readonly ReferenceKeeper[]=coreReferenceKeepers):Promise<DeletionResources>{const load=(name:string,hash:string,access:DataAccess,columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,undefined,`data/project-${name}.v1.sql`,{id:`native.project.files.${name}`,version:1,sha256:hash,access,parameters:[field('String')],columns});return new DeletionResources(await load('active-compile','a3a4abb8545011ef2269de572163c5bb35b9ffa2bfa606fbb3ff0d7d4f5b1315','read',[field('Bool')]),await load('delete','700b4e488d89df911fb0ea5851045f3e3e241e8905424c855135642139ffc1b3','write',[]),keepers);}
  private call(resource:AcceptedDataResource,id:string){return {id:resource.grant().id,version:1,arguments:[{kind:'text' as const,value:id}]};}
  active(db:Connection,id:string){return readOnConnection(db,this.activeResource,this.call(this.activeResource,id),'firstRequired',['Bool']);}
  async recheck(db:Connection,id:string,captured:import('@research-assistant/workbench-backend-sdk/data').DataRows):Promise<void>{let current;try{current=await this.active(db,id);}catch(cause){throw dataFailure(pluginError(cause));}if(!isDeepStrictEqual(current,captured)){const error=new PluginDataError('plugin_data_snapshot_changed','稿件活动编译状态已变化；本次尚未删除。',this.activeResource.packageKey(),this.activeResource.grant().id,1,'recheck');error.safeCause='writing_project_compile_state_changed';throw dataFailure(error);}}
  async delete(tx:Connection,id:string):Promise<void>{await writeIn(tx,this.deleteResource,this.call(this.deleteResource,id));}
  /** Refuses while a Core owner still refers to the record. Nothing has been removed when it throws. */
  async refuseWhileReferenced(db:Connection,id:string):Promise<void>{for(const keeper of this.keepers){let referred:boolean;try{referred=await keeper.refersTo(db,id);}catch(cause){throw this.ownerFailure(cause);}if(referred)throw failure('storage_error',`稿件仍有 ${keeper.reason}，不能删除；未清除任何文件。`,this.deleteResource.packageKey());}}
  /** Removes what Core owners keep only for the record, after the record itself is gone. */
  async removeDependents(db:Connection,id:string):Promise<void>{for(const keeper of this.keepers){try{await keeper.removeFor(db,id);}catch(cause){throw this.ownerFailure(cause);}}}
  /** A Core owner reports a failed statement with its own fixed message. */
  private ownerFailure(cause:unknown):NativeHostError{if(cause instanceof NativeHostError)return cause;return failure('storage_error',cause instanceof Error?cause.message:String(cause),this.deleteResource.packageKey());}
}
