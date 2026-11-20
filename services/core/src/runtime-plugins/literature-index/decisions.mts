// Original SQL-prefix observations and exact decision slot replay. Successful decoding precedes cell capture.
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {BindValue} from '@appthreat/sqlite3';
import type {IndexInputV1,IndexDecisionV1} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
import type {DecisionOrigin} from '../../ai/structured-resource-validation/flow.mts';
import {allArrays, firstArray} from '../../storage/positional-sql.mts';
import type {Connection} from '../../storage/connection.mts';
import {IndexResources,type IndexSql} from './resources.mts';
import {Error} from './failure.mts';
type Scalar={kind:'Null'}|{kind:'Integer';value:bigint}|{kind:'Real';bits:bigint}|{kind:'Text'|'Blob';bytes:Uint8Array};
type Observation={kind:'Statement';key:IndexSql}|{kind:'Row';cells:Scalar[]};
export interface Need{input:IndexInputV1;observations:Observation[]}
export interface Decided{need:Need;decision:IndexDecisionV1;origin:DecisionOrigin}
export class Cache{readonly values:Decided[]=[];}
export class IndexRun{
  private slot=0;private readonly observations:Observation[]=[];
  constructor(readonly resources:IndexResources,readonly cache:Cache){}
  sql(key:IndexSql){this.observations.push({kind:'Statement',key});return this.resources.sql(key);}
  row<T>(row:readonly unknown[],decode:(row:readonly unknown[])=>T){const value=decode(row),cells:Scalar[]=row.map(cell=>{if(cell===null)return{kind:'Null'};if(typeof cell==='bigint')return{kind:'Integer',value:cell};if(typeof cell==='number'){const bits=new DataView(new ArrayBuffer(8));bits.setFloat64(0,cell,true);return{kind:'Real',bits:bits.getBigUint64(0,true)};}if(typeof cell==='string')return{kind:'Text',bytes:Buffer.from(cell)};if(cell instanceof Uint8Array)return{kind:'Blob',bytes:cell.slice()};throw new globalThis.Error('unsupported SQLite cell');});this.observations.push({kind:'Row',cells});return value;}
  decide(input:IndexInputV1):IndexDecisionV1{const need={input,observations:structuredClone(this.observations)},decided=this.cache.values[this.slot];if(decided===undefined)throw new Error('Need',need);if(!rustEqual(decided.need,need))throw new Error('Conflict',structuredClone(decided.origin));this.slot++;if(decided.decision.kind==='rejected')throw new Error('Rejected',{message:decided.decision.message,origin:structuredClone(decided.origin)});return structuredClone(decided.decision);}
  validate(input:IndexInputV1){if(this.decide(input).kind!=='validated')throw Error.mismatch();}
  flag(input:IndexInputV1){const decision=this.decide(input);if(decision.kind!=='flag')throw Error.mismatch();return decision.value;}
}
// This is the direct installed-driver adaptation for the original rusqlite row API, not an additional domain port.
export async function readRows<T>(run:IndexRun,db:Connection,key:IndexSql,args:readonly BindValue[],decode:(r:readonly unknown[])=>T,observe=true):Promise<T[]>{let statement;try{statement=await db.prepare(run.sql(key),{integerMode:'bigint'});return (await allArrays(statement,args)).map(r=>observe?run.row(r,decode):decode(r));}catch(cause){throw Error.from(cause);}finally{if(statement!==undefined)await statement.finalize();}}
export async function readRow<T>(run:IndexRun,db:Connection,key:IndexSql,args:readonly BindValue[],decode:(r:readonly unknown[])=>T,observe=true):Promise<T|undefined>{let statement;try{statement=await db.prepare(run.sql(key),{integerMode:'bigint'});const r=await firstArray(statement,args);return r===undefined?undefined:observe?run.row(r,decode):decode(r);}catch(cause){throw Error.from(cause);}finally{if(statement!==undefined)await statement.finalize();}}
export async function write(run:IndexRun,db:Connection,key:IndexSql,args:readonly BindValue[]){try{return BigInt((await db.run(run.sql(key),[...args])).changes);}catch(cause){throw Error.from(cause);}}
export function required<T>(value:T|undefined):T{if(value===undefined)throw Error.fromDatabase(new globalThis.Error('Query returned no rows'));return value;}
function columnError(index:number){return Object.assign(new globalThis.Error('Invalid SQLite column type'),{code:'SQLITE_MISMATCH',column:index});}
export function text(r:readonly unknown[],index:number){if(typeof r[index]!=='string')throw columnError(index);return r[index] as string;}
export function integer(r:readonly unknown[],index:number){if(typeof r[index]!=='bigint')throw columnError(index);return r[index] as bigint;}
export function optionalText(r:readonly unknown[],index:number){return r[index]===null?null:text(r,index);}
export function optionalInteger(r:readonly unknown[],index:number){return r[index]===null?null:integer(r,index);}
export function boolean(r:readonly unknown[],index:number){return integer(r,index)!==0n;}
