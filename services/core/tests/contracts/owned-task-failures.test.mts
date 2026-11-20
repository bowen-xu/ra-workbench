import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OwnedTask} from '../../src/runtime-plugins/native/owned-task.mts';
import {NativeHostError,NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {referenceWorker,referenceReadFailure} from '../../src/runtime-plugins/literature-trace/service/reference-records.mts';

test('an escaping task rejection retains its exact cause and original reference read diagnostic',async()=>{
 const cause=new Error('private synthetic SQL body');let observed:unknown;
 const task=new OwnedTask(async()=>{throw cause;});await assert.rejects(task.take(),error=>error===cause);assert.equal(task.failureKind(),'rejected');
 await assert.rejects(referenceWorker(async()=>{throw cause;},(error,kind)=>{observed=error;assert.equal(kind,'rejected');return referenceReadFailure(error,kind);}),error=>{
  assert.ok(error instanceof NativeHostError);assert.equal(error.code,'db_query_worker_failed');assert.equal(error.message,'参考文献查询工作线程失败：REFERENCE_READ_PANICKED');assert.ok(!Buffer.from(NativeHostErrorSerde.encode(error)).toString().includes(cause.message));return true;
 });assert.equal(observed,cause);
});
test('an expected Native failure is returned from the action without being classified as a panic',async()=>{
 const cause=NativeHostError.new('storage_error','synthetic original failure');let mapped=false;
 await assert.rejects(referenceWorker(async()=>{throw cause;},()=>{mapped=true;return NativeHostError.new('unexpected_mapping','must not run');}),error=>error===cause);assert.equal(mapped,false);
});
test('cancellation before dispatch records actual cancellation and never enters the action',async()=>{
 let calls=0;const task=new OwnedTask(async()=>{calls++;return 1;});task.abort();await assert.rejects(task.take(),/native task cancelled before start/u);
 const failure=task.failureKind();assert.equal(failure,'cancelledBeforeStart');assert.ok(failure!==null);assert.equal(calls,0);const error=referenceReadFailure(undefined,failure);assert.equal(error.code,'db_query_worker_failed');assert.equal(error.message,'参考文献查询工作线程失败：REFERENCE_READ_CANCELLED');await task.settle();
});
test('cancelling a waiter does not invent a task failure or discard its eventual owned result',async()=>{
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<number>(),controller=new AbortController(),reason=new Error('synthetic waiter cancellation');
 const task=new OwnedTask(async()=>{entered.resolve();return finish.promise;}),pending=task.take(controller.signal);await entered.promise;controller.abort(reason);await assert.rejects(pending,error=>error===reason);assert.equal(task.failureKind(),null);finish.resolve(17);assert.equal(await task.take(),17);assert.equal(task.failureKind(),null);await task.settle();
});
