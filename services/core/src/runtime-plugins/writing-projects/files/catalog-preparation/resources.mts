// Original core/runtime_plugins/writing_projects/files/catalog_preparation/resources.rs, Workbench c54f796.
import type {Connection} from '../../../../storage/connection.mts';
import {field,readOnConnection,writeOnConnection} from '../../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {AcceptedDataResource} from '../../../data.mts';
import type {DataAccess,DataField} from '@research-assistant/workbench-backend-sdk/data';
import {CatalogResources} from '../catalog.mts';
export class Resources {
  private constructor(readonly catalog:CatalogResources,private readonly retryResource:AcceptedDataResource,private readonly pendingResource:AcceptedDataResource,private readonly currentResource:AcceptedDataResource,private readonly countsResource:AcceptedDataResource,private readonly externalResource:AcceptedDataResource,private readonly errorResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<Resources>{const text=field('String'),load=(name:string,hash:string,access:DataAccess,parameters:readonly DataField[],columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-note-prepare-${name}.v1.sql`,{id:`writing.projects.note-prepare-${name}`,version:1,sha256:hash,access,parameters,columns});return new Resources(await CatalogResources.load(catalog,package_),await load('retry','9a2d45cf4bf02548192e0d1ee68b89c473f20d7c8fa1fd8ca71ab4aa9f344c75','write',[text,text],[]),await load('pending','8f03117178c930c98e37728d404c04209f991d31c6690cb8292096afab710687','read',[text,text],[text,text,text]),await load('current','db90cd6040af3a9bd886ac6b250d59ea6be38a59809db737ae6e735412ee0a29','read',[text,text],[text]),await load('counts','c50012082e928506ae367e988bed1c4459aa75d964a69435d19230b8cbedf534','read',[text,text],[field('I64'),field('I64')]),await load('external','d51a858c59106f8f5c0ae399471e4f2057e87d0f28e808e59464d9055be11f4f','write',[text,text],[]),await load('error','e063ddd94c4f52d688987f5f9d3390a49a71c080164a50dbed34a42dec03244a','write',[text,text,text],[]));}
  private call(resource:AcceptedDataResource,values:readonly string[]){return {id:resource.grant().id,version:1,arguments:values.map(value=>({kind:'text' as const,value}))};}
  async retry(db:Connection,statuses:readonly[string,string]):Promise<void>{await writeOnConnection(db,this.retryResource,this.call(this.retryResource,statuses));}
  pending(db:Connection,statuses:readonly[string,string]){return readOnConnection(db,this.pendingResource,this.call(this.pendingResource,statuses),'all',['String','String','String']);}
  current(db:Connection,id:string,path:string){return readOnConnection(db,this.currentResource,this.call(this.currentResource,[id,path]),'firstOptional',['String']);}
  counts(db:Connection,statuses:readonly[string,string]){return readOnConnection(db,this.countsResource,this.call(this.countsResource,statuses),'firstRequired',['I64','I64']);}
  async external(db:Connection,id:string,path:string):Promise<void>{await writeOnConnection(db,this.externalResource,this.call(this.externalResource,[id,path]));}
  async error(db:Connection,id:string,path:string,cause:string):Promise<void>{await writeOnConnection(db,this.errorResource,this.call(this.errorResource,[id,path,cause]));}
}
