// Original core/runtime_plugins/project_files/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../storage/connection.mts';
import {ColumnCodec,field,PluginDataError,readOnConnection} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
const COLUMNS=Array<ColumnCodec>(7).fill('String');
export class ProjectReadResources {
  private constructor(private readonly listResource:AcceptedDataResource,readonly getResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ProjectReadResources>{const load=(name:string,sha256:string,parameters:ReturnType<typeof field>[])=>AcceptedDataResource.load(catalog,package_,undefined,`data/project-${name}.v1.sql`,{id:`native.project.files.${name}`,version:1,sha256,access:'read',parameters,columns:COLUMNS.map(field)});return new ProjectReadResources(await load('list','984682e0f0a6dc090417eff79de388e3beba03ae27248b54b9c4c7778370554d',[]),await load('get','1a45b8c3b3897d30007ac62a0c174abdcebb60e609d7dc6d58ac4a689c7c1973',[field('String')]));}
  list(db:Connection):Promise<DataRows>{return readOnConnection(db,this.listResource,{id:this.listResource.grant().id,version:1,arguments:[]},'all',COLUMNS);}
  get(db:Connection,id:string):Promise<DataRows>{return readOnConnection(db,this.getResource,{id:this.getResource.grant().id,version:1,arguments:[{kind:'text',value:id}]},'firstOptional',COLUMNS);}
  async recheck(db:Connection,id:string,captured:DataRows):Promise<void>{if(!isDeepStrictEqual(await this.get(db,id),captured)){const error=new PluginDataError('plugin_data_snapshot_changed','插件计算所依据的数据已变化；本次尚未提交。',this.getResource.packageKey(),this.getResource.grant().id,1,'recheck');error.safeCause='writing_project_read_set_changed';throw error;}}
}
