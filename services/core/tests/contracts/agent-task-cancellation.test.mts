import {RunError,ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import {Notify} from '../original/agent/cancellation-source-child-original/notify.mts';
import {selectNotifyOrCompletion} from '../original/agent/workspace-submission-original/execution-original-concurrency-node.mts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {SubtaskSpec} from '@research-assistant/agent-core/subtasks';
import {AgentTaskRegistry} from '../../src/agent/tasks.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {AsyncMutex,MutexUnwind} from '../../src/storage/synchronization.mts';
import {conversation, gate, canceled, withinFiveSeconds,tick} from '../original/agent/execution-task-contracts-original/task-fixture.mts';

function scope(parent: string, child: string, context: string, depth: number): SubtaskSpec {
  return {parent_conversation_id: parent, child_conversation_id: child,
    parent_context_snapshot_id: context, child_context_snapshot_id: context,
    depth, model_calls: 4n, tool_calls: 4n, approved_servers: new Set()};
}

test('a poisoned commit gate refuses new commits while cancellation can still publish', async () => {
  const signal = new CancellationSignal(), panic = new MutexUnwind('synthetic claimed commit unwind');
  await assert.rejects(signal.commitIfActive(() => {throw panic;}), cause => cause === panic);
  const refused = await signal.commitIfActive(() => assert.fail('poisoned gate must not commit'));
  assert.equal(refused.ok, false);
  assert.equal(signal.isCancelled(), false);
  await signal.cancel();
  assert.equal(signal.isCancelled(), true);
});

test('pending parent cancellation gates a new child while its claimed commit finishes', async () => {
  const registry = new AgentTaskRegistry(), id = conversation(), context = randomUUID();
  const entered = gate(), release = gate();
  const parent = registry.start(id, async signal => {
    const committed = await signal.commitIfActive(async () => {
      entered.resolve(); await release.promise;
      assert.equal(signal.isCancelled(), false, 'claimed commit still owns the publication gate');
    });
    assert.equal(committed.ok, true);
    await signal.cancelled(); throw canceled();
  });
  try {
    await withinFiveSeconds(entered.promise);
    assert.equal(registry.cancel(id, parent.runId()), true);
    assert.equal(parent.entry.cancellation.isCancelled(), false);
    const child = registry.startChild(scope(id, id, context, 0), scope(id, conversation(), context, 1),
      async signal => {await signal.cancelled(); throw canceled();});
    assert.equal(await withinFiveSeconds(child.wait()), 'Canceled');
    release.resolve();
    assert.equal(await withinFiveSeconds(parent.wait()), 'Canceled');
  } finally {release.resolve(); await registry.shutdown();}
});

test('pending child cancellation gates a new grandchild before the child commit releases', async () => {
  const registry = new AgentTaskRegistry(), parentId = conversation(), childId = conversation(), context = randomUUID();
  const entered = gate(), release = gate();
  const parent = registry.start(parentId, async signal => {await signal.cancelled(); throw canceled();});
  const childScope = scope(parentId, childId, context, 1);
  const child = registry.startChild(scope(parentId, parentId, context, 0), childScope, async signal => {
    const committed = await signal.commitIfActive(async () => {
      entered.resolve(); await release.promise;
      assert.equal(signal.isCancelled(), false);
    });
    assert.equal(committed.ok, true);
    await signal.cancelled(); throw canceled();
  });
  try {
    await withinFiveSeconds(entered.promise);
    assert.equal(registry.cancel(parentId, parent.runId()), true);
    assert.equal(child.entry.cancellation.isCancelled(), false);
    const grandchild = registry.startChild(childScope, scope(childId, conversation(), context, 2),
      async signal => {await signal.cancelled(); throw canceled();});
    assert.equal(await withinFiveSeconds(grandchild.wait()), 'Canceled');
    release.resolve();
    assert.equal(await withinFiveSeconds(parent.wait()), 'Canceled');
    assert.equal(await withinFiveSeconds(child.wait()), 'Canceled');
  } finally {release.resolve(); await registry.shutdown();}
});

test('canceling a queued mutex acquisition loses its place without releasing the active guard',async()=>{
  const lock=new AsyncMutex({count:0}),owner=await lock.acquire(),controller=new AbortController(),reason=new Error('queued observer left');
  const first=lock.acquire(controller.signal),second=lock.acquire(),third=lock.acquire();
  controller.abort(reason);await assert.rejects(first,cause=>cause===reason);
  assert.equal(lock.isIdle(),false);assert.equal(lock.tryAcquire(),null);
  owner.release();const next=await withinFiveSeconds(second);next.value.count++;
  assert.equal(lock.tryAcquire(),null);next.release();const last=await withinFiveSeconds(third);
  assert.equal(last.value.count,1);last.release();assert.equal(lock.isIdle(),true);
  await assert.rejects(lock.acquire(controller.signal),cause=>cause===reason);assert.equal(lock.isIdle(),true);
});

test('canceling an observer queued on the original join lock leaves the retained task intact',async()=>{
  const registry=new AgentTaskRegistry(),release=gate(),controller=new AbortController(),reason=new Error('join observer canceled');
  const receipt=registry.start(conversation(),async signal=>{await release.promise;assert.equal(signal.isCancelled(),false);});
  const guard=await receipt.entry.join.acquire(),handle=guard.value.handle;
  try {
    const pending=receipt.observe(controller.signal);controller.abort(reason);
    await assert.rejects(withinFiveSeconds(pending),cause=>cause===reason);
    assert.equal(guard.value.handle,handle);assert.equal(guard.value.result,null);assert.equal(receipt.isFinished(),false);
    guard.release();release.resolve();assert.equal(await withinFiveSeconds(receipt.wait()),'Completed');
  }finally{guard.release();release.resolve();await registry.shutdown();}
});

test('canceling an active observation releases its join guard and preserves the original recovery result',async()=>{
  const registry=new AgentTaskRegistry(),release=gate(),controller=new AbortController(),reason=new Error('active observer left');
  const detail=ToolOutcomeDiagnostic.tryFromValue({code:'ORIGINAL_TASK_RECOVERY',phase:'receipt',safeCause:'synthetic_owned_failure'});
  let cleanups=0;const receipt=registry.startWithCleanup(conversation(),null,async signal=>{await release.promise;assert.equal(signal.isCancelled(),false);throw new RunError('ToolOutcomeUnknownDiagnostic',detail);},async outcome=>{cleanups++;return outcome;});
  try {
    const pending=receipt.observe(controller.signal);await tick();controller.abort(reason);
    await assert.rejects(withinFiveSeconds(pending),cause=>cause===reason);
    const guard=receipt.entry.join.tryAcquire();assert.ok(guard);assert.equal(guard.value.result,null);guard.release();
    assert.equal(receipt.isFinished(),false);assert.equal(cleanups,0);release.resolve();
    const result=await withinFiveSeconds(receipt.observe());assert.equal(result.completion,'RecoveryRequired');assert.equal(result.diagnostic,detail);
    assert.equal(await receipt.wait(),'RecoveryRequired');assert.equal(cleanups,1);
  }finally{release.resolve();await registry.shutdown();}
});

test('notification winning the original select disposes the task observer before returning',async()=>{
  const registry=new AgentTaskRegistry(),release=gate(),notify=new Notify();
  const receipt=registry.start(conversation(),async signal=>{await release.promise;assert.equal(signal.isCancelled(),false);});
  try {
    const selected=selectNotifyOrCompletion(notify,signal=>receipt.wait(signal));await tick();notify.notifyOne();
    assert.deepEqual(await withinFiveSeconds(selected),{kind:'notified'});assert.equal(receipt.isFinished(),false);
    const guard=receipt.entry.join.tryAcquire();assert.ok(guard,'losing observation must release the actual join lock');guard.release();
    release.resolve();assert.equal(await withinFiveSeconds(receipt.wait()),'Completed');
  }finally{release.resolve();await registry.shutdown();}
});

test('completion or failure winning the original select cannot consume the next notification',async()=>{
  const registry=new AgentTaskRegistry(),notify=new Notify(),receipt=registry.start(conversation(),async()=>{});
  try {
    assert.deepEqual(await selectNotifyOrCompletion(notify,signal=>receipt.wait(signal)),{kind:'completed',completion:'Completed'});
    notify.notifyOne();await withinFiveSeconds(notify.notified());
    const original=new Error('original completion failure');
    await assert.rejects(selectNotifyOrCompletion(notify,()=>{throw original;}),cause=>cause===original);
    notify.notifyOne();await withinFiveSeconds(notify.notified());
  }finally{await registry.shutdown();}
});

test('canceling the original select settles both observations without canceling the retained task',async()=>{
  const registry=new AgentTaskRegistry(),release=gate(),entered=gate(),notify=new Notify(),controller=new AbortController(),reason=new Error('outer select left');
  const receipt=registry.start(conversation(),async signal=>{await release.promise;assert.equal(signal.isCancelled(),false);});
  try {
    const pending=selectNotifyOrCompletion(notify,signal=>{entered.resolve();return receipt.wait(signal);},controller.signal);
    await entered.promise;controller.abort(reason);await assert.rejects(withinFiveSeconds(pending),cause=>cause===reason);
    assert.equal(receipt.isFinished(),false);const guard=receipt.entry.join.tryAcquire();assert.ok(guard);guard.release();
    notify.notifyOne();await withinFiveSeconds(notify.notified());release.resolve();assert.equal(await withinFiveSeconds(receipt.wait()),'Completed');
  }finally{release.resolve();await registry.shutdown();}
});
