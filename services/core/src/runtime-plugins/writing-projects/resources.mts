// Original core/runtime_plugins/writing_projects/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {ColumnCodec,field,PluginDataError,readOnConnection,writeOnConnection} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import type {DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {WritingSessionDraft} from '@research-assistant/workbench-backend-sdk/writing-project';
import {failure,dataFailure} from './index.mts';
const COLUMNS=Array<ColumnCodec>(7).fill('String');
export class ProjectReadResources {
  private constructor(private readonly listResource:AcceptedDataResource,readonly getResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ProjectReadResources>{const load=(name:string,sha256:string,parameters:ReturnType<typeof field>[])=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256,access:'read',parameters,columns:COLUMNS.map(field)});return new ProjectReadResources(await load('list','984682e0f0a6dc090417eff79de388e3beba03ae27248b54b9c4c7778370554d',[]),await load('get','1a45b8c3b3897d30007ac62a0c174abdcebb60e609d7dc6d58ac4a689c7c1973',[field('String')]));}
  list(db:Connection):Promise<DataRows>{return readOnConnection(db,this.listResource,{id:this.listResource.grant().id,version:1,arguments:[]},'all',COLUMNS);}
  get(db:Connection,id:string):Promise<DataRows>{return readOnConnection(db,this.getResource,{id:this.getResource.grant().id,version:1,arguments:[{kind:'text',value:id}]},'firstOptional',COLUMNS);}
  async recheck(db:Connection,id:string,captured:DataRows):Promise<void>{if(!isDeepStrictEqual(await this.get(db,id),captured)){const error=new PluginDataError('plugin_data_snapshot_changed','插件计算所依据的数据已变化；本次尚未提交。',this.getResource.packageKey(),this.getResource.grant().id,1,'recheck');error.safeCause='writing_project_read_set_changed';throw error;}}
}
const SESSION_COLUMNS:ColumnCodec[]=['String','String','OptionalString','String','String','String'];
export class SessionResources {
  private constructor(readonly readResource:AcceptedDataResource,private readonly writeResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<SessionResources>{const read=await AcceptedDataResource.load(catalog,package_,'writing_projects','data/project-session.v1.sql',{id:'writing.projects.session',version:1,sha256:'5a32fdf1701c3c3dc143d3933f6687b3fa8aeeadf1581384732107679308ac32',access:'read',parameters:[field('String')],columns:SESSION_COLUMNS.map(field)}),write=await AcceptedDataResource.load(catalog,package_,'writing_projects','data/project-session-upsert.v1.sql',{id:'writing.projects.session-upsert',version:1,sha256:'64e18f0a28e6614a1a42a23632c66b307819e79ebfacb03572a1747864349ac0',access:'write',parameters:SESSION_COLUMNS.slice(0,5).map(field),columns:[]});return new SessionResources(read,write);}
  read(db:Connection,id:string):Promise<DataRows>{return readOnConnection(db,this.readResource,{id:this.readResource.grant().id,version:1,arguments:[{kind:'text',value:id}]},'firstOptional',SESSION_COLUMNS);}
  async save(db:Connection,draft:WritingSessionDraft):Promise<void>{let openPaths:string,cursorState:string,layoutState:string;try{openPaths=JSON.stringify(draft.openPaths);cursorState=new TextDecoder().decode(encodeJsonValue(draft.cursorState));layoutState=new TextDecoder().decode(encodeJsonValue(draft.layoutState));}catch(cause){throw failure('storage_error',String(cause),this.writeResource.packageKey());}const arguments_:DataValue[]=[{kind:'text',value:draft.manuscriptId},{kind:'text',value:openPaths},draft.activePath===null?{kind:'null',value:null}:{kind:'text',value:draft.activePath},{kind:'text',value:cursorState},{kind:'text',value:layoutState}];try{await writeOnConnection(db,this.writeResource,{id:this.writeResource.grant().id,version:1,arguments:arguments_});}catch(cause){throw dataFailure(cause as PluginDataError);}}
}
