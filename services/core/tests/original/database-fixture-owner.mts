/** Node ownership binding for original final-Arc fixture checks and Rust drop.
 * Object aliases are not leases: observe the actual admission queue and SQL
 * mutex, then close the same SQL/log owner before attempting a cold reopen. */
import assert from 'node:assert/strict';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {Database} from '../../src/data-interface/database.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {openFixtureConnection} from './agent/sqlite-fixture-owner.mts';

export function assertDatabaseOperationsReleased(database:Database):void{
  assert.ok(database.owner,'original fixture must retain its paired admission owner');
  assert.equal(database.owner.operationsIdle(),true,'original fixture still has accepted admission work');
  assert.equal(database.raw.isIdle(),true,'original fixture still has accepted SQL work');
}

export async function closeFixtureDatabase(database:Database):Promise<void>{
  try{await database.close();}
  catch(cause){
    // Rust drop cannot return its already-known recovery fence. Node final close
    // still reports it after physical teardown. Never suppress SQL/log failures.
    if(!(cause instanceof DataError&&cause.kind==='Admission'&&cause.cause instanceof DataRuntimeError&&cause.cause.code==='data_recovery_required'))throw cause;
    await database.raw.runForDrop(async sql=>assert.equal(sql.open,false,'fenced final close must finish physical SQL'));
  }
}

export async function openFixtureDatabase(filename:string,log:string):Promise<Database>{
  let paired:Database|undefined;
  const sql=await openFixtureConnection(filename,async connection=>{if(paired)await closeFixtureDatabase(paired);else await connection.close();});
  await migrate(sql);paired=await Database.open(sql,log);return paired;
}
