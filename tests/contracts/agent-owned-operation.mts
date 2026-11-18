// Node Future-Drop adapter contracts for original cancellation.rs::CancellableTransport/Stream.
// These verify the new physical owner adapter, not the full original turn regression suite.
import assert from 'node:assert/strict';
import test from 'node:test';
import {PassThrough} from 'node:stream';
import {once} from 'node:events';
import {CancellationSignal} from '../../services/core/src/ai/provider/cancellation.mts';
import {OwnedOperation} from '../../services/core/src/agent/cancellation/owned-operation.mts';
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{promise,resolve};}
test('canceled admission never constructs the owned operation',async()=>{
 const cancellation=new CancellationSignal();await cancellation.cancel();let started=0;
 const result=await cancellation.race(new OwnedOperation(async()=>{started++;return 7;}));
 assert.equal(result.ok,false);assert.equal(started,0);
});
test('canceling a pending read closes its actual stream and joins cleanup',async()=>{
 const cancellation=new CancellationSignal(),stream=new PassThrough(),closed=once(stream,'close'),started=deferred<void>(),cleanup=deferred<void>();let joined=false;
 const operation=new OwnedOperation(async signal=>{
  signal.addEventListener('abort',()=>stream.destroy(),{once:true});started.resolve();
  await closed;await cleanup.promise;joined=true;throw new Error('read aborted');
 });
 const result=cancellation.race(operation);await started.promise;await cancellation.cancel();let finished=false;void result.then(()=>{finished=true;});await closed;await Promise.resolve();
 assert.equal(stream.destroyed,true);assert.equal(finished,false);assert.equal(joined,false);
 cleanup.resolve();assert.equal((await result).ok,false);assert.equal(joined,true);
});
test('a naturally returned resource transfers without premature disposal',async()=>{
 const cancellation=new CancellationSignal(),resource={closed:0};
 const result=await cancellation.race(new OwnedOperation(async()=>resource,async value=>{value.closed++;}));
 assert.equal(result.ok,true);if(!result.ok)throw new Error('successful operation expected');assert.equal(result.value,resource);assert.equal(resource.closed,0);
});
test('a late resource produced after cancellation is closed exactly once',async()=>{
 const cancellation=new CancellationSignal(),started=deferred<void>(),complete=deferred<{closed:number}>(),resource={closed:0};
 const operation=new OwnedOperation(async()=>{started.resolve();return complete.promise;},async value=>{value.closed++;});
 const result=cancellation.race(operation);await started.promise;await cancellation.cancel();complete.resolve(resource);
 assert.equal((await result).ok,false);assert.equal(resource.closed,1);await operation[Symbol.asyncDispose]();assert.equal(resource.closed,1);
});
test('a disposal failure is retained instead of silently detaching its owner',async()=>{
 const cancellation=new CancellationSignal(),started=deferred<void>(),complete=deferred<number>(),failure=new Error('close failed');
 const result=cancellation.race(new OwnedOperation(async()=>{started.resolve();return complete.promise;},async()=>{throw failure;}));
 await started.promise;await cancellation.cancel();complete.resolve(1);await assert.rejects(result,error=>error===failure);
});
test('a failed operation preserves its original failure',async()=>{
 const cancellation=new CancellationSignal(),failure=new Error('original failure');
 await assert.rejects(cancellation.race(new OwnedOperation(async()=>{throw failure;})),error=>error===failure);
});
test('a disposed owner cannot start and does not invoke its action',async()=>{
 let started=0;const operation=new OwnedOperation(async()=>{started++;return 1;});await operation[Symbol.asyncDispose]();
 assert.throws(()=>operation.run(new AbortController().signal),/disposed operation/u);assert.equal(started,0);
});
