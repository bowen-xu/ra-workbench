import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {Database} from '../../src/data-interface/index.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {NoteProjectionRuntimeError} from '../../src/notes/catalog/node-runtime.mts';
import type {Connection} from '../../src/storage/connection.mts';

test('default original fixture closes SQL and projection after its test',async t=>{
 let sql:Connection|undefined;
 let runtime:ReturnType<typeof projectionRuntimeFor>|undefined;
 await t.test('original unowned SQL scope',async()=>{
  sql=await openFixtureConnection();runtime=projectionRuntimeFor(sql);
  assert.equal((await sql.get("select ra_note_fold_v1('Alpha') as value"))?.value,'alpha');
 });
 assert.ok(sql);assert.equal(sql.open,false);assert.ok(runtime);
 const closedRuntime=runtime;assert.throws(()=>closedRuntime.text.fold('Alpha'),cause=>cause instanceof NoteProjectionRuntimeError&&cause.code==='note_query_runtime_closed');
});

test('owned original fixture stops its SQL log owner before closing and can reopen the pair',async t=>{
 const root=await mkdtemp(join(tmpdir(),'original-sql-owned-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const filename=join(root,'fixture.sqlite'),log=join(root,'log');
 let owner:Database|undefined;
 let original:Connection|undefined;
 let closedByOwner=false;
 await t.test('managed SQL scope',async()=>{
  const sql=await openFixtureConnection(filename,async connection=>{
   assert.equal(connection.open,true,'native SQL must remain available for owner shutdown');
   assert.ok(owner);await owner.close();closedByOwner=true;
  });
  original=sql;await migrate(sql);owner=await Database.open(sql,log);
  await sql.exec('create table fixture_close_marker(value text not null)');
  await sql.run("insert into fixture_close_marker values('original')");
 });
 assert.equal(closedByOwner,true);assert.ok(original);assert.equal(original.open,false);
 assert.ok(owner?.owner);assert.equal((await owner.owner.inspect()).closed,true);
 const sql=await openFixtureConnection(filename);
 const reopened=await Database.open(sql,log);
 try{assert.equal((await sql.get('select value from fixture_close_marker'))?.value,'original');}
 finally{await reopened.close();}
});
