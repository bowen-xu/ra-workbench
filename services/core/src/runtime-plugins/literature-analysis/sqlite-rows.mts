import type {BindValue} from '@appthreat/sqlite3';
// Node ordinal-row adapter for the original Analysis rusqlite call sites; it owns no domain SQL.
import type {Connection} from '../../storage/connection.mts';
export type Row=readonly unknown[];
export async function* query(db:Connection,sql:string,args:readonly BindValue[]):AsyncGenerator<Row>{const statement=await db.prepare(sql);try{await statement.bind([...args]);for(;;){const row=await statement.get({rowMode:'array'});if(row===undefined)break;if(!Array.isArray(row))throw new Error('InvalidColumnType');yield row;}}finally{await statement.finalize();}}
export async function optional(db:Connection,sql:string,args:readonly BindValue[]):Promise<Row|null>{for await(const row of query(db,sql,args))return row;return null;}
export async function required(db:Connection,sql:string,args:readonly BindValue[]):Promise<Row>{const row=await optional(db,sql,args);if(row===null)throw Object.assign(new Error('Query returned no rows'),{code:'SQLITE_NOTFOUND'});return row;}
export function text(row:Row,index:number):string{if(typeof row[index]!=='string')throw conversion(index,'Text');return row[index];}export function optionalText(row:Row,index:number):string|null{return row[index]===null?null:text(row,index);}
export function integer(row:Row,index:number):bigint{const value=row[index];if(typeof value==='bigint')return value;if(typeof value==='number'&&Number.isSafeInteger(value))return BigInt(value);throw conversion(index,'Integer');}export function optionalInteger(row:Row,index:number):bigint|null{return row[index]===null?null:integer(row,index);}
export function conversion(index:number,type:string,cause?:unknown){return Object.assign(new Error(`FromSqlConversionFailure(${index},${type})`,{cause}),{code:'FromSqlConversionFailure',column:index,sqlType:type});}
