// Original core/runtime_plugins/writing_projects/citation_metadata/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {Connection} from '../../../storage/connection.mts';
import {field,PluginDataError,readOnConnection,type ColumnCodec} from '../../../data-interface/plugin-resources.mts';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import type {CitationMetadataKind} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
export class Resources {
  private constructor(private readonly resource:AcceptedDataResource,private readonly kind:CitationMetadataKind){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage,kind:CitationMetadataKind):Promise<Resources>{const [name,hash]=kind==='bindings'?['citation-bindings','ad52c976fde4ee44b2acee01cec735854ce26c71a4f03b2bcd2fe6d12aace4f5']:['bibliography-status','84b75cc1f3f6657fa535088c8a11b40036bf0f069e4d8eb251fb83ec1afacadc'];return new Resources(await AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256:hash,access:'read',parameters:[field('String')],columns:Resources.columns(kind).map(field)}),kind);}
  private static columns(kind:CitationMetadataKind):ColumnCodec[]{return kind==='bindings'?Array.from({length:7},()=> 'String'):['String','OptionalString','OptionalString','String'];}
  read(db:Connection,id:string):Promise<DataRows>{return readOnConnection(db,this.resource,{id:this.resource.grant().id,version:1,arguments:[{kind:'text',value:id}]},this.kind==='bindings'?'all':'firstOptional',Resources.columns(this.kind));}
  async recheck(db:Connection,id:string,captured:DataRows):Promise<void>{if(!isDeepStrictEqual(await this.read(db,id),captured)){const error=new PluginDataError('plugin_data_snapshot_changed','插件计算所依据的数据已变化；请重新读取。',this.resource.packageKey(),this.resource.grant().id,1,'recheck');error.safeCause='writing_citation_metadata_read_set_changed';throw error;}}
}
