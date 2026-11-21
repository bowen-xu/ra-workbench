import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {access} from 'node:fs/promises';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {platform,fixtureLifetime,ownFixtureDatabase,ownFixtureService} from '../original/runtime-plugins/literature-trace/save-original-platform-node.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {TempDir} from '../original/runtime-plugins/general-original/fixture.mts';

test('original lifetime closes service and SQL/log before its temporary data, even after another cleanup fails',async t=>{
  const owned=fixtureLifetime(t),directory=owned.use(await TempDir.new()),sql=await openFixtureConnection(path.join(directory.path,'store.sqlite3'));await migrate(sql);
  const database=await ownFixtureDatabase(owned,sql,path.join(directory.path,'data-log')),service=ownFixtureService(owned,new RuntimePluginCatalog(null));
  const failure=new Error('synthetic additional cleanup failure');owned.defer(()=>{throw failure;});
  await assert.rejects(owned.disposeAsync(),cause=>cause===failure);
  platform.assertOperationsReleased(service);platform.assertOperationsReleased(database);assert.equal(sql.open,false);await assert.rejects(access(directory.path));
});

test('original platform refuses service release while actual host admission is retained',async t=>{
  const owned=fixtureLifetime(t),service=ownFixtureService(owned,new RuntimePluginCatalog(null)),held=await service.hostMutex.acquire();
  assert.throws(()=>platform.assertOperationsReleased(service));const shutdown=service.shutdown();
  try{assert.equal(await platform.pollPending(shutdown),true);assert.throws(()=>platform.assertOperationsReleased(service));}finally{held.release();}
  await shutdown;platform.assertOperationsReleased(service);assert.throws(()=>platform.assertOperationsReleased({}),TypeError);
});

test('original mutex uses actual asynchronous leases and preserves the same guarded value',async()=>{
  const value={marker:'original value'},mutex=platform.mutex(value),first=await mutex.lock(),queued=mutex.lock();
  try{assert.equal(await platform.pollPending(queued),true);}finally{first.release();}
  const second=await queued;try{assert.equal(second.value,value);}finally{second.release();}
});
