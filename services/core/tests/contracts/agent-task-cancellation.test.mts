import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {SubtaskSpec} from '@research-assistant/agent-core/subtasks';
import {AgentTaskRegistry} from '../../src/agent/tasks.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {MutexUnwind} from '../../src/storage/synchronization.mts';
import {conversation, gate, canceled, withinFiveSeconds} from '../original/agent/execution-task-contracts-original/task-fixture.mts';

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
