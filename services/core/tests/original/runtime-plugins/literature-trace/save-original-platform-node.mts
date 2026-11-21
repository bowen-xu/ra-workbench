/** Actual Node task, FIFO and final-owner bindings for the original test bodies. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {Database} from '../../../../src/data-interface/database.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import type {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {AsyncMutex} from '../../../../src/storage/synchronization.mts';
import {DEBUG_ASSERTIONS} from '../../../../src/app/development-build.mts';
import {assertDatabaseOperationsReleased,closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {platform as tasks} from './save-original-task-node.mts';
import {fifo} from './service-fifo-node.mts';
import type {ServiceLifecyclePlatform} from './service-lifecycle-original-contract.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import type {AppStorePaths,AppStorePorts} from '../../../../src/storage/ports.mts';
import {sources as coreSources} from '../../../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';

export function fixtureLifetime(t:TestContext):AsyncDisposableStack{
  const owned=new AsyncDisposableStack();t.after(()=>owned.disposeAsync());return owned;
}
export async function ownFixtureDatabase(owned:AsyncDisposableStack,connection:Connection,filename:string):Promise<Database>{
  const database=await Database.open(connection,filename);owned.defer(()=>closeFixtureDatabase(database));return database;
}
export function ownFixtureService(owned:AsyncDisposableStack,catalog:RuntimePluginCatalog):LiteratureTraceService{
  const service=new LiteratureTraceService(catalog);owned.defer(()=>service.shutdown());return service;
}
/** Forward original AppStore startup with the actual App-selected SQL and borrowed
 * projection producer; the coupled owner closes callbacks before releasing Wasm. */
export async function ownFixtureStore(owned:AsyncDisposableStack,paths:AppStorePaths,ports:AppStorePorts):Promise<AppStore>{
  assert.equal(ports.noteProjectionRuntime,undefined,'fixture owns its projection lifetime');
  const runtime=await openNoteProjectionRuntime(),factory=ports.sqlConnectionFactory??coreSources().sqlConnectionFactory;assert.ok(factory);
  let store:AppStore|undefined,connection:Connection|undefined;
  owned.defer(async()=>{if(store)await closeFixtureDatabase(store.sharedAgentConnection());else if(connection?.open)await connection.close();assert.ok(connection===undefined||!connection.open,'projection cannot close before SQL');runtime.close();});
  store=await AppStore.openWithPaths(paths,{...ports,noteProjectionRuntime:runtime,sqlConnectionFactory:async filename=>{connection=await factory(filename);return connection;}});return store;
}
export const platform={
  ...tasks,fifo,debugAssertions:DEBUG_ASSERTIONS,
  assertOperationsReleased(owner:object):void{
    if(owner instanceof Database){assertDatabaseOperationsReleased(owner);return;}
    if(owner instanceof LiteratureTraceService){assert.equal(owner.operationOwnersReleased(),true,'original service must finish physical shutdown before final release');return;}
    throw new TypeError('foreign original operation owner');
  },
  mutex<T>(value:T){const owned=new AsyncMutex(value);return{lock:()=>owned.acquire()};},
} satisfies ServiceLifecyclePlatform & {fifo:typeof fifo;pollPending:typeof tasks.pollPending;isFinished:typeof tasks.isFinished};
