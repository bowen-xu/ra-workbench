// Original three fixed, package-accepted resources; row decoding preserves exact floating bits.
import type {DataCall,DataField,DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {DuplicateDecisionRequestV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import {readOnConnection,writeOnConnection,RowPolicy,type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const TEXT:DataField={dataType:'text',nullable:false},CANDIDATES:readonly ColumnCodec[]=['String','String','String','String','String','String','F64Bits'];
export class DuplicateResources{
 private constructor(readonly candidatesResource:AcceptedDataResource,readonly historyResource:AcceptedDataResource,readonly decisionResource:AcceptedDataResource){}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const load=(name:string,id:string,sha256:string,access:'read'|'write',parameters:DataField[],columns:DataField[])=>AcceptedDataResource.load(catalog,package_,'literature_library',`data/${name}.v1.sql`,{id:`literature.duplicate-review.${id}`,version:1,sha256,access,parameters,columns});return new DuplicateResources(await load('duplicate-candidates-list','candidates-list','9c54803c87939193c921523392160319cba4df269585a0a370974020f6c604b7','read',[],Array(7).fill(TEXT)),await load('duplicate-merge-history','merge-history','2ba4edfbf0ddb01ebd152ec818effa02304e3e5b8d490713fe6bea4cd56c0300','read',[],Array(7).fill(TEXT)),await load('duplicate-candidate-decide','candidate-decide','b14dfd0e27351620cc3eb70799842748f25188b6f169f41bd3f1cac63ed044d7','write',[TEXT,TEXT],[]));}
 clone(){return new DuplicateResources(this.candidatesResource.clone(),this.historyResource.clone(),this.decisionResource.clone());}
 packageKey(){return this.candidatesResource.packageKey();}
 candidates(db:Connection):Promise<DataRows>{return readOnConnection(db,this.candidatesResource,call(this.candidatesResource,[]),RowPolicy.All,CANDIDATES);}
 history(db:Connection):Promise<DataRows>{return readOnConnection(db,this.historyResource,call(this.historyResource,[]),RowPolicy.All,Array(7).fill('String'));}
 decide(db:Connection,request:DuplicateDecisionRequestV1){return writeOnConnection(db,this.decisionResource,call(this.decisionResource,[{kind:'text',value:request.candidateId},{kind:'text',value:request.decision}]));}
}
function call(resource:AcceptedDataResource,arguments_:DataValue[]):DataCall{return{id:resource.grant().id,version:resource.grant().version,arguments:arguments_};}
