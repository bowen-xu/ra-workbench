import assert from 'node:assert/strict';
import {DataError} from '../../../../src/data-interface/error.mts';
import type {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
export {openFixtureConnection as openSql} from '../sqlite-fixture-owner.mts';
export {migrate} from '../../../../src/storage/testing-migrations.mts';
export {scalar,sqlInteger} from '../../sqlite-values.mts';
export async function withSql<T>(database:Database,body:(sql:Connection)=>Promise<T>):Promise<T> {
  const guard=await database.lock();try{return await body(guard.raw);}finally{await guard.close();}
}
export async function closeDatabase(database:Database):Promise<void> {
  try{await database.close();}catch(cause){
    if(!(cause instanceof DataError&&cause.kind==='Admission'&&cause.cause instanceof Error&&'code'in cause.cause&&cause.cause.code==='data_recovery_required'))throw cause;
  }
  assert.equal(await database.raw.runForDrop(async sql=>sql.open),false,'physical SQL must close before the paired log is reused');
}
export function retainDatabase(database:Database):AsyncDisposable {
  return {[Symbol.asyncDispose]:()=>closeDatabase(database)};
}
