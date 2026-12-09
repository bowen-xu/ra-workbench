// Original core/runtime_plugins/project_files/files/checkpoints/resources.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../../storage/connection.mts';
import {field,readOnConnection,writeOnConnection} from '../../../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../../index.mts';
import {AcceptedDataResource} from '../../../data.mts';
import type {DataAccess,DataField,DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {DocumentCheckpointSerde,type CheckpointRecord} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
export function recordMatches(rows:DataRows,record:CheckpointRecord|null):boolean{if(rows.rows.length===0&&record===null)return true;if(rows.rows.length!==1||record===null)return false;const row=rows.rows[0]!;if(row.length!==2||row[0]?.kind!=='integer'||row[1]?.kind!=='text'||row[0].value<0n||row[0].value!==record.revision)return false;try{return isDeepStrictEqual(DocumentCheckpointSerde.decode(Buffer.from(row[1].value)),record.checkpoint);}catch{return false;}}
export class Resources {
  private constructor(private readonly readResource:AcceptedDataResource,private readonly pathsResource:AcceptedDataResource,private readonly writeResource:AcceptedDataResource){}
  static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<Resources>{const text=field('String'),integer=field('U64'),load=(name:string,hash:string,access:DataAccess,parameters:readonly DataField[],columns:readonly DataField[])=>AcceptedDataResource.load(catalog,package_,undefined,`data/project-checkpoint-${name}.v1.sql`,{id:`native.project.files.checkpoint-${name}`,version:1,sha256:hash,access,parameters,columns});return new Resources(await load('read','6154b46d09a6251d55237ebc6374d54eb8df112ae8afd2e643b30bdf6d366142','read',[text,text],[integer,text]),await load('paths','b699fbe2ecd96af6ab2d700b24c8dc7924c7a60ebbe55ad399adfd19cdd779cb','read',[text],[text]),await load('upsert','c9c9ae1d372a7c4d7aa606849c9b04ba3cfe00582594187ff42bc738659722e0','write',[text,text,integer,text],[]));}
  private call(resource:AcceptedDataResource,values:readonly DataValue[]){return {id:resource.grant().id,version:1,arguments:values};}
  read(db:Connection,id:string,path:string){return readOnConnection(db,this.readResource,this.call(this.readResource,[{kind:'text',value:id},{kind:'text',value:path}]),'firstOptional',['U64','String']);}
  paths(db:Connection,id:string){return readOnConnection(db,this.pathsResource,this.call(this.pathsResource,[{kind:'text',value:id}]),'all',['String']);}
  async write(db:Connection,record:CheckpointRecord,json:string):Promise<void>{await writeOnConnection(db,this.writeResource,this.call(this.writeResource,[{kind:'text',value:record.checkpoint.manuscriptId},{kind:'text',value:record.checkpoint.relativePath},{kind:'integer',value:BigInt.asIntN(64,record.revision)},{kind:'text',value:json}]));}
}
