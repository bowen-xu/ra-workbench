// Original core/runtime_plugins/writing_projects/files/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../storage/connection.mts';
import {field,readOnConnection,writeOnConnection,PluginDataError,type ColumnCodec} from '../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {DataAccess,DataCall,DataField,DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {ProjectReadResources} from '../resources.mts';
const FILE_COLUMNS:readonly ColumnCodec[]=['String','String','String','I64','String','String'];
export function loadFileList(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){return AcceptedDataResource.load(catalog,package_,'writing_projects','data/project-files.v1.sql',{id:'writing.projects.files',version:1,sha256:'deebbd3b40405b9de6a1a5b44ec49903b0edffdbd9a173625497bd12fc539095',access:'read',parameters:[field('String')],columns:FILE_COLUMNS.map(field)});}
export function readFileList(db:Connection,resource:AcceptedDataResource,id:string){return readOnConnection(db,resource,{id:resource.grant().id,version:1,arguments:[{kind:'text',value:id}]},'all',FILE_COLUMNS);}
export class FileResources {
  private constructor(readonly projects:ProjectReadResources,readonly filesResource:AcceptedDataResource,private readonly pendingResource:AcceptedDataResource,private readonly clearResource:AcceptedDataResource,private readonly indexResource:AcceptedDataResource,private readonly touchResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<FileResources>{const text=field('String'),load=(name:string,hash:string,access:DataAccess,parameters:readonly DataField[],columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256:hash,access,parameters,columns});return new FileResources(await ProjectReadResources.load(catalog,package_),await loadFileList(catalog,package_),await load('pending-citation-writes','769b2dcdac8499f2828f31764d64863e0c8154f71db72cedd3c89d899d34bdba','read',[text],[text]),await load('clear-citation-writes','6524e8dd4c35b36242d03109c4d48b006a37ce776e35aa127846705c1c4d526d','write',[text],[]),await load('file-upsert','e0af4ccfc7fc60921abaa5f3fe7380d25eff58e882e48953788f6475120058da','write',[text,text,text,field('I64'),text],[]),await load('touch','96589127b930fbaef08504cf202a7f5106694453e23c28e5df2c19239ad37989','write',[text],[]));}
  private call(resource:AcceptedDataResource,id:string):DataCall{return {id:resource.grant().id,version:1,arguments:[{kind:'text',value:id}]};}
  pending(db:Connection,id:string){return readOnConnection(db,this.pendingResource,this.call(this.pendingResource,id),'firstOptional',['String']);}
  async recheckPending(db:Connection,id:string,captured:DataRows):Promise<void>{if(!isDeepStrictEqual(await this.pending(db,id),captured)){const error=new PluginDataError('plugin_data_snapshot_changed','插件计算所依据的数据已变化；本次尚未提交。',this.pendingResource.packageKey(),this.pendingResource.grant().id,1,'recheck');error.safeCause='writing_citation_redo_read_set_changed';throw error;}}
  files(db:Connection,id:string){return readFileList(db,this.filesResource,id);}
  clear(db:Connection,id:string){return writeOnConnection(db,this.clearResource,this.call(this.clearResource,id));}
  async index(db:Connection,id:string,path:string,kind:string,size:bigint,hash:string):Promise<void>{await writeOnConnection(db,this.indexResource,{id:this.indexResource.grant().id,version:1,arguments:[{kind:'text',value:id},{kind:'text',value:path},{kind:'text',value:kind},{kind:'integer',value:BigInt.asIntN(64,size)},{kind:'text',value:hash}]});await this.touch(db,id);}
  touch(db:Connection,id:string){return writeOnConnection(db,this.touchResource,this.call(this.touchResource,id));}
}
