import {randomUUID} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {saveCoreNote} from '../original/recovery/optional-owner-original-fixture.mts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {Database, DatabaseGuard} from '../../src/data-interface/database.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {withDbGuard} from '../original/runtime-plugins/literature-trace/context-metadata-original/data.mts';

test('original guarded fixture retains actual SQL/admission through await and releases after rejection', async () => {
  const directory=await mkdtemp(path.join(tmpdir(),'ra-original-guard-'));
  let database:Database|undefined;
  try {
    const sql=await openFixtureConnection(path.join(directory,'store.sqlite3'),async connection=>{if(database)await database.close();else await connection.close();});
    await migrate(sql);database=await Database.open(sql,path.join(directory,'data-log'));
    const store=await AppStore.forTestDatabase(database,path.join(directory,'objects'));
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),failure=new Error('synthetic guarded fixture rejection');
    const pending=withDbGuard(store,async guard=>{assert.ok(guard instanceof DatabaseGuard);assert.equal(guard.raw,sql);assert.ok(guard.fence());entered.resolve();await release.promise;throw failure;});
    const rejected=assert.rejects(pending,cause=>cause===failure);
    await entered.promise;
    let observed=false;
    const next=database.withGuard(async guard=>{observed=true;assert.deepEqual(await guard.raw.get('select 17 as value'),{value:17});});
    try {await setImmediate();assert.equal(observed,false);}finally{release.resolve();}
    await rejected;await next;assert.equal(observed,true);
    assert.equal(await withDbGuard(store,guard=>guard.raw.inTransaction),false);
    const note=await saveCoreNote(store,randomUUID(),randomUUID());assert.ok(Buffer.from(encodeJsonValue(note)).toString().includes('Core note remains available'));
  } finally {await database?.close();await rm(directory,{recursive:true,force:true});}
});
