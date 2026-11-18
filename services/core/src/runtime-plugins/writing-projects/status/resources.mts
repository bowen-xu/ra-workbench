// Original core/runtime_plugins/writing_projects/status/resources.rs, Workbench c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {Connection} from '../../../storage/connection.mts';
import {field,writeOnConnection} from '../../../data-interface/plugin-resources.mts';
import type {StatusAction} from '../status.mts';
export class StatusResource {
  private constructor(private readonly resource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage,action:StatusAction):Promise<StatusResource>{const [name,hash]=action==='Archive'?['archive','a0266a15f49b18a792ab47e09295816d09f454434f48368166dfb51df0475af0']:['restore','c04890965039664cfa7b65fcfb9b21d29087835c4ca3f10f7a231758c86f2f9c'];return new StatusResource(await AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256:hash,access:'write',parameters:[field('String')],columns:[]}));}
  write(connection:Connection,id:string):Promise<bigint>{return writeOnConnection(connection,this.resource,{id:this.resource.grant().id,version:1,arguments:[{kind:'text',value:id}]});}
}
