import test from 'node:test';
import assert from 'node:assert/strict';
import {platform as tasks} from '../original/runtime-plugins/literature-trace/save-original-task-node.mts';

test('cancel before original closure dispatch prevents acceptance',async()=>{
  let entered=false;const task=tasks.spawn(async()=>{entered=true;return 1;});task.abort();
  await assert.rejects(task.promise,tasks.isCancelled);assert.equal((await task.settled).status,'rejected');assert.equal(entered,false);assert.equal(tasks.isFinished(task),true);
});

test('cancelled original observer retains the accepted value until physical completion',async()=>{
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let completed=false;
  const task=tasks.spawn(async()=>{entered.resolve();await release.promise;completed=true;return 19;});await entered.promise;task.abort();
  await assert.rejects(task.promise,tasks.isCancelled);assert.equal(tasks.isFinished(task),false);assert.equal(completed,false);
  release.resolve();assert.deepEqual(await task.settled,{status:'fulfilled',value:19});assert.equal(tasks.isFinished(task),true);
});

test('actual rejection remains with the retained original task after observer cancellation',async()=>{
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),failure=new Error('synthetic retained failure');
  const task=tasks.spawn(async()=>{entered.resolve();await release.promise;throw failure;});await entered.promise;task.abort();await assert.rejects(task.promise,tasks.isCancelled);
  release.resolve();const outcome=await task.settled;assert.equal(outcome.status,'rejected');if(outcome.status==='rejected')assert.equal(outcome.reason,failure);
});

test('original channels retain FIFO values including undefined and receiver enrollment order',async()=>{
  const [sender,receiver]=tasks.channel<number|undefined>();sender.send(undefined);sender.send(7);assert.equal(await receiver.recv(),undefined);assert.equal(await receiver.recv(),7);
  const first=receiver.recv(),second=receiver.recv();sender.send(8);sender.send(9);assert.deepEqual(await Promise.all([first,second]),[8,9]);
});

test('elapsed original receive cannot consume a later release marker',async()=>{
  const [sender,receiver]=tasks.channel<string>();await assert.rejects(receiver.recvTimeout(0),tasks.isElapsed);
  sender.send('later release');assert.equal(await receiver.recvTimeout(1000),'later release');
  assert.throws(()=>receiver.recvTimeout(-1),TypeError);
});

test('original blocking closure awaits its channel without blocking Node dispatch',async()=>{
  const [sender,receiver]=tasks.channel<number>(),task=tasks.spawnBlocking(()=>receiver.recv());
  assert.equal(await tasks.pollPending(task.promise),true);sender.send(11);assert.equal(await task.promise,11);assert.equal(await tasks.pollPending(task.promise),false);
});

test('original Notify coalesces stored permits and wakes enrolled waiters once',async()=>{
  const notify=tasks.notify();notify.notifyOne();notify.notifyOne();await notify.notified();
  const first=notify.notified(),second=notify.notified();assert.equal(await tasks.pollPending(first),true);notify.notifyOne();await first;
  assert.equal(await tasks.pollPending(second),true);notify.notifyOne();await second;
});

test('task observation classifiers reject unrelated failures and foreign task objects',()=>{
  assert.equal(tasks.isCancelled(new Error('foreign')),false);assert.equal(tasks.isElapsed(new Error('foreign')),false);
  assert.throws(()=>tasks.isFinished({promise:Promise.resolve(1),settled:Promise.resolve({status:'fulfilled',value:1}),abort(){}}),TypeError);
});
