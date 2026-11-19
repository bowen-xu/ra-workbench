// Original candidate conversion precedes BEGIN; scope rows are trusted fixed SELECT envelopes only.
import type {Connection} from '../../storage/connection.mts';
import {PluginDataError,readOnConnection,RowPolicy,type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {AcceptedDataResource} from '../data.mts';
import type {DataCall,DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {MergePrepareInputV1} from '@research-assistant/workbench-backend-sdk/duplicate-merge-prepare';
import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {MergeProblem,type MergePhase} from './outcome.mts';
import type {MergeResources} from './resources.mts';
export interface CapturedMerge{input:MergePrepareInputV1}
export async function capture(db:Connection,r:MergeResources,candidateId:string,survivorItemId:string):Promise<CapturedMerge>{const rows=await read(db,r.outer.header,[text(candidateId)],'header',RowPolicy.FirstOptional,['String','String']),row=rows.rows[0];if(!row)throw new MergeProblem('header',{kind:'missing'});if(row.length!==2||row[0]?.kind!=='text'||row[1]?.kind!=='text')throw MergeProblem.binding('header','typed-candidate');return{input:{candidateId,survivorItemId,leftItemId:row[0].value,rightItemId:row[1].value}};}
export function call(resource:AcceptedDataResource,arguments_:readonly DataValue[]):DataCall{return{id:resource.grant().id,version:resource.grant().version,arguments:arguments_};}
export async function read(db:Connection,resource:AcceptedDataResource,args:readonly DataValue[],phase:MergePhase,policy:RowPolicy,codecs:readonly ColumnCodec[]):Promise<DataRows>{try{return await readOnConnection(db,resource,call(resource,args),policy,codecs);}catch(cause){if(!(cause instanceof PluginDataError))throw cause;throw MergeProblem.data(phase,cause);}}
export const text=(value:string):DataValue=>({kind:'text',value});
export function encode<T>(value:T,phase:MergePhase,serde?:Serde<T>){try{return new TextDecoder().decode(serde?serde.encode(value):encodeJsonValue(value as JsonValue));}catch(cause){throw new MergeProblem(phase,{kind:'snapshotCodec',diagnostic:cause instanceof Error?cause.message:String(cause)});}}
export function strings(rows:DataRows,phase:MergePhase){return rows.rows.map(row=>{if(row.length!==1||row[0]?.kind!=='text')throw MergeProblem.binding(phase,'typed-string-row');return row[0].value;});}
export function one(rows:DataRows,phase:MergePhase){const value=strings(rows,phase)[0];if(value===undefined)throw MergeProblem.binding(phase,'required-string-row');return value;}
export async function scope<T,U>(db:Connection,resource:AcceptedDataResource,values:T,id:string,phase:MergePhase,serde:Serde<U>,inputSerde?:Serde<T>):Promise<U[]>{const json=encode(values,phase,inputSerde),rows=await read(db,resource,[text(json),text(id)],phase,RowPolicy.All,['String']);return strings(rows,phase).map(json=>{try{return serde.decode(Buffer.from(json));}catch{throw MergeProblem.binding(phase,'scope-codec');}});}
