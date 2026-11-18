// Original core/runtime_plugins/writing_projects/files/directories/resources.rs, Workbench c54f796.
import type {Connection} from '../../../../storage/connection.mts';
import {field,writeIn} from '../../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {AcceptedDataResource} from '../../../data.mts';
import type {DataAccess,DataField} from '@research-assistant/workbench-backend-sdk/data';
import {MetadataResource} from '../../metadata/resources.mts';
import {SessionResources} from '../../resources.mts';
import {ChangeResources} from '../changes/resources.mts';
import type {FileResources} from '../resources.mts';
import {Observation,Relations} from './probe.mts';
export class DirectoryResources {
  private constructor(readonly changes:ChangeResources,readonly metadata:MetadataResource,readonly sessions:SessionResources,readonly manuscript:AcceptedDataResource,readonly files:AcceptedDataResource,private readonly drafts:AcceptedDataResource,private readonly renameDraftResource:AcceptedDataResource,private readonly deleteDraftResource:AcceptedDataResource,private readonly touchResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage,base:FileResources):Promise<DirectoryResources>{const text=field('String'),load=(name:string,hash:string,access:DataAccess,parameters:readonly DataField[],columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256:hash,access,parameters,columns});return new DirectoryResources(await ChangeResources.load(catalog,package_),await MetadataResource.load(catalog,package_),await SessionResources.load(catalog,package_),base.projects.getResource,base.filesResource,await load('directory-draft-paths','59e524c03550fbbb0f10c5cfe94f8cd646bd3aebd752a70a281a8c9501ceb9fa','read',[text],[text]),await load('directory-draft-rename','b0b2367d8f335f48edfd9606045ca8be878f9fa6cec9273168dc1bc4951d7994','write',[text,text,text],[]),await load('draft-delete','6d48fb5e85dde34efb4ebf6fd2ecad7a9f69616992f26ba0965b03e62ac07acb','write',[text,text],[]),await load('touch','96589127b930fbaef08504cf202a7f5106694453e23c28e5df2c19239ad37989','write',[text],[]));}
  async capture(tx:Connection,id:string):Promise<Relations>{return new Relations(await Observation.capture(tx,this.manuscript,id),await Observation.capture(tx,this.files,id),await Observation.capture(tx,this.drafts,id),await Observation.capture(tx,this.sessions.readResource,id));}
  private async write(tx:Connection,resource:AcceptedDataResource,values:readonly string[]):Promise<void>{await writeIn(tx,resource,{id:resource.grant().id,version:1,arguments:values.map(value=>({kind:'text' as const,value}))});}
  renameDraft(tx:Connection,id:string,from:string,to:string){return this.write(tx,this.renameDraftResource,[id,from,to]);}
  deleteDraft(tx:Connection,id:string,path:string){return this.write(tx,this.deleteDraftResource,[id,path]);}
  touch(tx:Connection,id:string){return this.write(tx,this.touchResource,[id]);}
}
