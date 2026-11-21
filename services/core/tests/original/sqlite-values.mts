import assert from 'node:assert/strict';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection} from '../../src/storage/connection.mts';

export async function scalar(db:Connection,sql:string,bindings:readonly(string|bigint)[]=[]):Promise<unknown> {
  const row=await db.get(sql,bindings);assert.ok(row);return Object.values(row)[0];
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
