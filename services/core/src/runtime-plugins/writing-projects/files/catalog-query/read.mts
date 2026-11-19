// Original core/runtime_plugins/writing_projects/files/catalog_query/read.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../../../storage/connection.mts';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {queryOrderAssetKey,type QueryPlan,type QueryRead,type QuerySnapshot} from '@research-assistant/workbench-backend-sdk/writing-catalog-query';
import type {QuerySql} from './resources.mts';
type SqlValue=string|number|bigint|Uint8Array|null;
export class QueryReadError extends Error {
 constructor(readonly kind:'InvalidQuery'|'QueryReturnedNoRows'|'InvalidColumnType',readonly columnIndex?:number){super(kind);this.name='QueryReadError';}
}
/** The original read transaction returns typed SQL failures; other unwinds reach its guard. */
export function isQueryFailure(cause:unknown):cause is Error {
 return cause instanceof QueryReadError||cause instanceof Error&&'errno' in cause&&typeof cause.errno==='number'&&'code' in cause&&typeof cause.code==='string'&&cause.code.startsWith('SQLITE_');
}
async function query<Value>(db:Connection,sql:string,args:readonly SqlValue[],decode:(row:readonly unknown[])=>Value,first=false):Promise<Value[]> {
 const mode=db.integerMode;db.configure('integerMode','bigint');
 try {
  const statement=await db.prepare(sql);
  try {
   if(!statement.readonly)throw new QueryReadError('InvalidQuery');
   await statement.bind([...args]);const values:Value[]=[];
   for(;;){const row=await statement.get({rowMode:'array'});if(row===undefined)break;if(!Array.isArray(row))throw new QueryReadError('InvalidColumnType');values.push(decode(row));if(first)break;}
   return values;
  } finally {
   // Rust Statement's drop ignores finalization errors while releasing the statement.
   try{await statement.finalize();}catch(cause){if(!isQueryFailure(cause))throw cause;}
  }
 } finally {db.configure('integerMode',mode);}
}
function string(row:readonly unknown[],index:number):string {const value=row[index];if(typeof value!=='string'||!value.isWellFormed())throw new QueryReadError('InvalidColumnType',index);return value;}
function integer(row:readonly unknown[],index:number):bigint {const value=row[index];if(typeof value!=='bigint')throw new QueryReadError('InvalidColumnType',index);return toI64(value);}
function sqlValue(row:readonly unknown[],index:number):SqlValue {const value=row[index];if(value===null||typeof value==='string'||typeof value==='number'||typeof value==='bigint'||value instanceof Uint8Array)return value;throw new QueryReadError('InvalidColumnType',index);}
function strings(row:readonly unknown[],count:number):DataValue[]{return Array.from({length:count},(_,index)=>({kind:'text',value:string(row,index)}));}
function required<Value>(value:Value|undefined):Value{if(value===undefined)throw new QueryReadError('QueryReturnedNoRows');return value;}
async function scoped<Value>(db:Connection,sql:QuerySql,kind:string,plan:QueryPlan,decode:(row:readonly unknown[])=>Value,first=false):Promise<Value[]> {
 return query(db,sql.scoped(kind,plan.terms.length>0),plan.terms.length>0?[]:[plan.status],decode,first);
}
export async function capture(db:Connection,sql:QuerySql,plan:QueryPlan):Promise<QuerySnapshot> {
 const revision=required((await query(db,sql.get('catalog-query-generation.v1.sql'),[],row=>integer(row,0),true))[0]);
 const snapshot=(read:QueryRead):QuerySnapshot=>({revision,read});
 if(plan.cursor.kind==='rejected'||plan.cursor.kind==='ready'&&plan.cursor.cursor.revision!==revision)return snapshot({stage:'cursorBoundary'});
 if(!plan.includes)return snapshot({stage:'excluded'});
 const versions=required((await query(db,sql.get('catalog-query-versions.v1.sql'),[],row=>[string(row,0),string(row,1),string(row,2)] as const,true))[0]);
 if(!isDeepStrictEqual(versions,plan.versions))return snapshot({stage:'versionMismatch',versions});
 const timestamp=(await scoped(db,sql,'timestamp',plan,row=>[string(row,0),string(row,1)] as const,true))[0];
 if(timestamp)return snapshot({stage:'timestampInvalid',manuscriptId:timestamp[0],path:timestamp[1]});
 const counts:DataRows={rows:await scoped(db,sql,'counts',plan,row=>[{kind:'text',value:string(row,0)},{kind:'integer',value:integer(row,1)}])};
 const issues:DataRows={rows:await scoped(db,sql,'issues',plan,row=>strings(row,3))};
 let after:SqlValue=null,cursorId='';
 if(plan.cursor.kind==='ready'){
  const cursor=plan.cursor.cursor,basis=(await query(db,sql.get(`catalog-query-after-${queryOrderAssetKey(plan.order)}.v1.sql`),[cursor.id],row=>sqlValue(row,0),true))[0];
  if(basis===undefined)return snapshot({stage:'cursorMissing'});after=basis;cursorId=cursor.id;
 }
 const args:SqlValue[]=[plan.status,after,cursorId,plan.limit+1n,...plan.terms.map(term=>term.parameter),...plan.terms.map(term=>term.raw)];
 const searching=plan.terms.length>0;
 const items:DataRows={rows:await query(db,sql.items(plan),args,row=>{
  const snippet=searching?string(row,7):'',manuscript=string(row,5),values:DataValue[]=Array.from({length:8},()=>({kind:'null',value:null}));
  values[5]={kind:'text',value:manuscript};for(const index of [0,1,2,3,4,6])values[index]={kind:'text',value:string(row,index)};values[7]={kind:'text',value:snippet};return values;
 })};
 return snapshot({stage:'ready',counts,issues,items});
}
