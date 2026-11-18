// Original core/runtime_plugins/writing_projects/creation/resources.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import {field,PreparedDataRead,writeIn} from '../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
import type {DataAccess,DataField,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {CreationPlan,Metadata} from '@research-assistant/workbench-backend-sdk/writing-project';
export class CreationResources{
 private constructor(readonly parent:AcceptedDataResource,private readonly standaloneResource:AcceptedDataResource,private readonly insertResource:AcceptedDataResource,private readonly fileResource:AcceptedDataResource,private readonly touch:AcceptedDataResource,private readonly deleteResource:AcceptedDataResource){}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const text=field('String'),load=(name:string,sha256:string,access:DataAccess,parameters:readonly DataField[],columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,'writing_projects',`data/project-${name}.v1.sql`,{id:`writing.projects.${name}`,version:1,sha256,access,parameters,columns});return new CreationResources(await load('parent-exists','9d7fb0dfc0ce5b4d24176d3483315a697c03e8746a27538258ec72f17c086620','read',[text],[field('Bool')]),await load('standalone-upsert','67e4118df63c13d0655238058c997ff1cf9808da5547b670ceaee8c8f6c93464','write',[text],[]),await load('insert','ea07a86cebbe2c9e27c9772056a9173f0508569aa21dca78e880fec694a8124b','write',[text,text,text,text],[]),await load('file-upsert','e0af4ccfc7fc60921abaa5f3fe7380d25eff58e882e48953788f6475120058da','write',[text,text,text,field('I64'),text],[]),await load('touch','96589127b930fbaef08504cf202a7f5106694453e23c28e5df2c19239ad37989','write',[text],[]),await load('delete','700b4e488d89df911fb0ea5851045f3e3e241e8905424c855135642139ffc1b3','write',[text],[]));}
 call(resource:AcceptedDataResource,arguments_:readonly DataValue[]){return {id:resource.grant().id,version:1,arguments:arguments_};}
 captureParent(db:Connection,id:string){return PreparedDataRead.capture(db,this.parent,this.call(this.parent,[{kind:'text',value:id}]));}
 private async write(db:Connection,resource:AcceptedDataResource,arguments_:readonly DataValue[]){await writeIn(db,resource,this.call(resource,arguments_));}
 standalone(db:Connection,id:string){return this.write(db,this.standaloneResource,[{kind:'text',value:id}]);}
 insert(db:Connection,plan:CreationPlan,metadata:Metadata){return this.write(db,this.insertResource,[plan.manuscriptId,plan.scope.projectId,metadata.title,metadata.rootPath].map(value=>({kind:'text',value})));}
 async index(db:Connection,id:string,path:string,kind:string,size:number,hash:string){await this.write(db,this.fileResource,[{kind:'text',value:id},{kind:'text',value:path},{kind:'text',value:kind},{kind:'integer',value:BigInt.asIntN(64,BigInt(size))},{kind:'text',value:hash}]);await this.write(db,this.touch,[{kind:'text',value:id}]);}
 delete(db:Connection,id:string){return this.write(db,this.deleteResource,[{kind:'text',value:id}]);}
}
