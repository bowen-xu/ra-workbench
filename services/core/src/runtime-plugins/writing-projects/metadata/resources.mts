// Original core/runtime_plugins/writing_projects/metadata/resources.rs, Workbench c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {Connection} from '../../../storage/connection.mts';
import {field,writeOnConnection} from '../../../data-interface/plugin-resources.mts';
import type {Metadata} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
export class MetadataResource {
  private constructor(private readonly resource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<MetadataResource>{return new MetadataResource(await AcceptedDataResource.load(catalog,package_,'writing_projects','data/project-update.v1.sql',{id:'writing.projects.update',version:1,sha256:'37f212b8f293091809c81cadbe1a5ff96996dac7b1dba16443e8412bceb3e78e',access:'write',parameters:Array.from({length:3},()=>field('String')),columns:[]}));}
  write(connection:Connection,id:string,metadata:Metadata):Promise<bigint>{return writeOnConnection(connection,this.resource,{id:this.resource.grant().id,version:1,arguments:[{kind:'text',value:id},{kind:'text',value:metadata.title},{kind:'text',value:metadata.rootPath}]});}
}
