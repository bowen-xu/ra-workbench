// Full original identity_lifecycle_tests.rs and connection_permit_tests.rs bodies.
// Node tasks yield at the original lease barriers; the Core import retains its
// own real permit after the HTTP observer drops its separate reference.
import assert from 'node:assert/strict';import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
import {ReceiverIdentity} from '../../../src/browser-connector/identity.mts';import {spawnImport} from '../../../src/browser-connector/server.mts';
import {originalConcurrency} from './browser-original-concurrency.mts';
import {waitOwned} from '../../../src/runtime-plugins/native/owned-task.mts';
interface Sender<T>{send(value:T):void}interface Receiver<T>{receive(timeoutMs:number):Promise<T>;tryReceive():{kind:'empty'}|{kind:'value';value:T}}
interface Joined<T>{join():Promise<T>}
interface Future<T> extends Joined<T>{abort():void}
interface OriginalConcurrency{
 channel<T>():readonly[Sender<T>,Receiver<T>];
 spawn<T>(operation:()=>Promise<T>|T):Joined<T>;
 future<T>(operation:(signal:AbortSignal)=>Promise<T>):Future<T>;
 semaphore(permits:number):{tryAcquireOwned():Parameters<typeof spawnImport>[0];acquire():Promise<Disposable>;availablePermits():number};
 isCancelled(error:unknown):boolean;
 timeout<T>(milliseconds:number,pending:Promise<T>):Promise<T>;
}
const runtime:OriginalConcurrency=originalConcurrency;
async function directory(t:TestContext){const root=await fs.mkdtemp(path.join(tmpdir(),'original-import-lease-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('shutdown_drain_waits_for_the_import_lease_after_its_http_waiter_is_gone',async t=>{
 const identity=await ReceiverIdentity.open(await directory(t)),completed=new Int32Array(new SharedArrayBuffer(4)),[entered,admitted]=runtime.channel<void>(),[release,finishImport]=runtime.channel<void>();
 const importer=runtime.spawn(()=>identity.withScope(async()=>{entered.send(undefined);await finishImport.receive(5_000);Atomics.store(completed,0,1);}));await admitted.receive(5_000);
 const[draining,started]=runtime.channel<void>(),[finished,drained]=runtime.channel<void>();
 const shutdown=runtime.spawn(async()=>{draining.send(undefined);await identity.waitForImports();assert.equal(Atomics.load(completed,0),1,'drain returned before the admitted import completed');finished.send(undefined);});
 await started.receive(5_000);assert.equal(drained.tryReceive().kind,'empty');release.send(undefined);assert.equal(await importer.join(),undefined);await drained.receive(5_000);await shutdown.join();
});
test('cancelled_http_waiter_retains_admission_until_its_blocking_import_finishes',async()=>{
 const slots=runtime.semaphore(1),slot=slots.tryAcquireOwned(),[entered,admitted]=runtime.channel<void>(),[release,finish]=runtime.channel<void>();
 const waiter=runtime.future(async signal=>{const pending=spawnImport(slot,async()=>{entered.send(undefined);await finish.receive(5_000);});try{return await waitOwned(pending,signal);}finally{slot.release();}});await admitted.receive(5_000);waiter.abort();await assert.rejects(waiter.join(),error=>runtime.isCancelled(error));
 assert.throws(()=>slots.tryAcquireOwned(),"cancelled waiter released a running import's slot");release.send(undefined);{using returnedSlot=await runtime.timeout(5_000,slots.acquire());void returnedSlot;}assert.equal(slots.availablePermits(),1);
});
test('successful_http_waiter_releases_the_admission_slot_after_its_import',async()=>{const slots=runtime.semaphore(1),slot=slots.tryAcquireOwned();let result:string;try{result=await spawnImport(slot,()=> 'durable receipt');}finally{slot.release();}assert.equal(result,'durable receipt');assert.equal(slots.availablePermits(),1);});
