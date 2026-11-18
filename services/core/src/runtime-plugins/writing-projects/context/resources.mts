// Original core/runtime_plugins/writing_projects/context/resources.rs, Workbench c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {Connection} from '../../../storage/connection.mts';
import {field,readOnConnection} from '../../../data-interface/plugin-resources.mts';
import {FileResources} from '../files/resources.mts';
export class Resources {
  private constructor(readonly files:FileResources,private readonly currentResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<Resources>{return new Resources(await FileResources.load(catalog,package_),await AcceptedDataResource.load(catalog,package_,'writing_projects','data/project-context-current-file.v1.sql',{id:'writing.projects.context-current-file',version:1,sha256:'e401b68f5950d6d8421c3049c9a85848992ebb278a4e4eada51d6794d79f2288',access:'read',parameters:[field('String'),field('String')],columns:[field('String')]}));}
  current(db:Connection,manuscript:string,path:string){return readOnConnection(db,this.currentResource,{id:this.currentResource.grant().id,version:1,arguments:[{kind:'text',value:manuscript},{kind:'text',value:path}]},'firstRequired',['String']);}
}
