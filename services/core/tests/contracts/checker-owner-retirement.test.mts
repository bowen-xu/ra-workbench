import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {AppStore} from '../../src/storage/app-store.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {sources} from '../../src/app/core-sources.mts';
import {AsyncMutex,AsyncRwLock} from '../../src/storage/synchronization.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {CleanupGuard} from '../../src/runtime-plugins/native/retirement.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {closeCheckerOwners} from '../../src/app/literature-catalog-check/owners.mts';

async function fixture(t:TestContext){
 const parent=path.resolve('.tmp/tests/checker-owner-retirement');await mkdir(parent,{recursive:true});const directory=await mkdtemp(path.join(parent,'case-')),projection=await openNoteProjectionRuntime();
 const app={identifier:PRODUCTION_IDENTIFIER,isDebugBuild:false,usesDevelopmentData:false,appDataDirectory:()=>path.join(directory,'data'),appConfigurationDirectory:()=>path.join(directory,'configuration'),runtimeEvents:new RuntimeEvents(()=>{})};
 const open=()=>AppStore.open(app,{...sources(),noteProjectionRuntime:projection}),store=await open();
 t.after(async()=>{try{await store.sharedAgentConnection().close();}finally{try{projection[Symbol.dispose]();}finally{await rm(directory,{recursive:true,force:true});}}});
 return{store,open,service:new LiteratureTraceService(new RuntimePluginCatalog(directory))};
}
test('idle observations retain both admitted and queued mutex/RW guards until their actual release',async()=>{
 const mutex=new AsyncMutex(undefined);assert.equal(mutex.isIdle(),true);const first=await mutex.acquire(),second=mutex.acquire();assert.equal(mutex.isIdle(),false);first.release();assert.equal(mutex.isIdle(),false);(await second).release();assert.equal(mutex.isIdle(),true);
 const rw=new AsyncRwLock();assert.equal(rw.isIdle(),true);const read=await rw.read(),write=rw.write(),later=rw.read();assert.equal(rw.isIdle(),false);read.release();const writer=await write;assert.equal(rw.isIdle(),false);writer.release();const last=await later;assert.equal(rw.isIdle(),false);last.release();assert.equal(rw.isIdle(),true);
});
test('retirement proof waits for the real Native operation and host guards',async()=>{
 const service=new LiteratureTraceService(new RuntimePluginCatalog(null));assert.equal(service.operationOwnersReleased(),false);
 const operation=await service.doiOperations.read(),host=await service.hostMutex.acquire();const stopped=service.shutdown();assert.equal(service.operationOwnersReleased(),false);operation.release();assert.equal(service.operationOwnersReleased(),false);host.release();await stopped;assert.equal(service.operationOwnersReleased(),true);await service.shutdown();assert.equal(service.operationOwnersReleased(),true);
 const late=await service.doiOperations.read();assert.equal(service.operationOwnersReleased(),false);late.release();assert.equal(service.operationOwnersReleased(),true);
});
test('checker teardown waits for the actual SQL guard and closes the physical pair before successful reopen',async t=>{
 const f=await fixture(t),database=f.store.sharedAgentConnection();await using guard=await f.store.connection();const sql=guard.raw;
 await sql.exec('create table synthetic_checker_retirement(value text)');await sql.run('insert into synthetic_checker_retirement values(?)',['retained']);await f.service.shutdown();
 let settled=false;const retiring=closeCheckerOwners(f.store,f.service).finally(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);assert.equal(sql.open,true);await guard.close();assert.equal(await retiring,true);assert.equal(sql.open,false);
 const reopened=await f.open();try{await using current=await reopened.connection();assert.equal((await current.raw.get('select value from synthetic_checker_retirement'))?.value,'retained');}finally{await reopened.sharedAgentConnection().close();}
});
test('a prior Native cleanup failure never becomes a successful release proof while SQL still closes',async t=>{
 const f=await fixture(t),guard=await f.store.connection(),sql=guard.raw;await guard.close();const cleanup=new CleanupGuard(f.service.cleanupFailed);cleanup[Symbol.dispose]();
 await assert.rejects(f.service.shutdown(),cause=>cause instanceof NativeHostError&&cause.code==='plugin_host_cleanup_blocked');assert.equal(await closeCheckerOwners(f.store,f.service),false);assert.equal(sql.open,false);
});
