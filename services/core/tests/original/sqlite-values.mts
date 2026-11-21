import assert from 'node:assert/strict';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection,Statement,TypedSqlRow} from '../../src/storage/connection.mts';

export async function scalar(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<unknown> {
  const row=await db.get(sql,bindings);assert.ok(row);return Object.values(row)[0];
}

function typedValue(row:TypedSqlRow,index:number):unknown{
  const column=row.columns[index],value=row.values[index];assert.ok(column);
  switch(column.type){
    case 'Integer':assert.equal(typeof value,'bigint');return value;
    case 'Real':assert.equal(typeof value,'number');return value;
    case 'Text':assert.ok(value instanceof Uint8Array);return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(value);
    case 'Blob':assert.ok(value instanceof Uint8Array);return Buffer.from(value);
    case 'Null':assert.equal(value,null);return null;
  }
}
async function firstTyped<T>(db:Connection,sql:string,bindings:readonly(string|bigint)[],read:(row:TypedSqlRow)=>T):Promise<T>{
  const statement=await db.prepare(sql);
  try{assert.ok(statement.getTyped,'original values require physical SQLite column types');await statement.bind([...bindings]);const row=await statement.getTyped();assert.ok(row);return read(row);}
  finally{await statement.finalize();}
}
/** Original first-column read does not decode later, unused columns. */
export function typedScalar(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<unknown>{return firstTyped(db,sql,bindings,row=>typedValue(row,0));}
export function typedRowValues(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<readonly unknown[]>{return firstTyped(db,sql,bindings,row=>row.values.map((_,index)=>typedValue(row,index)));}
export async function typedArrayRows(statement:Statement,bindings:readonly unknown[]):Promise<unknown[][]>{
  assert.ok(statement.getTyped,'original rows require physical SQLite column types');await statement.bind([...bindings]);const rows:unknown[][]=[];
  for(;;){const row=await statement.getTyped();if(row===undefined)return rows;rows.push(row.values.map((_,index)=>typedValue(row,index)));}
}

/** The original first-row positional read, including duplicate column names.
 * Bind and read through the async port so a worker keeps ownership of SQL. */
export async function rowValues(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<readonly unknown[]> {
  const statement=await db.prepare(sql);
  try {await statement.bind([...bindings]);const row=await statement.get({rowMode:'array'});assert.ok(Array.isArray(row));return row;}
  finally {await statement.finalize();}
}

export function sqlInteger(value:unknown):bigint {
  assert.ok(typeof value==='number'||typeof value==='bigint');
  return toI64(value);
}

export function sqlText(value:unknown):string{assert.ok(typeof value==='string');return value;}
export function sqlValues(row:Record<string,unknown>|undefined):unknown[]{assert.ok(row);return Object.values(row);}
