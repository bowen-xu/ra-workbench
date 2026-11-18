// Original core/runtime_plugins/writing_projects/files/changes/resources.rs, Workbench c54f796.
import type {Connection} from '../../../../storage/connection.mts';
import {field,writeOnConnection} from '../../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {AcceptedDataResource} from '../../../data.mts';
import {MetadataResource} from '../../metadata/resources.mts';
export class ChangeResources {
  private constructor(private readonly renameResource:AcceptedDataResource,private readonly deleteResource:AcceptedDataResource,readonly metadata:MetadataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ChangeResources>{const load=(name:string,hash:string,count:number)=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-file-${name}.v1.sql`,{id:`writing.projects.file-${name}`,version:1,sha256:hash,access:'write',parameters:Array.from({length:count},()=>field('String')),columns:[]});return new ChangeResources(await load('rename','4ff5967a7eca0e33fe1ea3c1b3b90e4c4f42221bd7c573400bf9ff3fe735f2a4',3),await load('delete','bd94eb1cb3913f8b0f1c2c105a6ac1d5e0b7fb00bf1b682b9e6c7bb65b1f1716',2),await MetadataResource.load(catalog,package_));}
  private call(resource:AcceptedDataResource,values:readonly string[]){return {id:resource.grant().id,version:1,arguments:values.map(value=>({kind:'text' as const,value}))};}
  rename(db:Connection,id:string,from:string,to:string){return writeOnConnection(db,this.renameResource,this.call(this.renameResource,[id,from,to]));}
  delete(db:Connection,id:string,path:string){return writeOnConnection(db,this.deleteResource,this.call(this.deleteResource,[id,path]));}
}
