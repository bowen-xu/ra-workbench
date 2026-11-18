// Original tasks/tests.rs final seven tests, retaining original cancellation/join/lineage order.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {SubtaskSpec} from '@research-assistant/agent-core/subtasks';
import {AgentTaskRegistry} from '../../../../src/agent/tasks.mts';
import {conversation,gate,canceled,registryFailure,tick,withinFiveSeconds} from './task-fixture.mts';
test('parent_cancellation_propagates_to_bounded_child',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),context=randomUUID(),waiting=gate();
  const parent=registry.start(parentId,async signal=>{await waiting.promise;assert.ok(signal.isCancelled());throw canceled();});
  const parentSpec:SubtaskSpec={parent_conversation_id:parentId,child_conversation_id:parentId,parent_context_snapshot_id:context,
    child_context_snapshot_id:context,depth:0,model_calls:4,tool_calls:4,approved_servers:new Set()};
  const childSpec:SubtaskSpec={parent_conversation_id:parentId,child_conversation_id:childId,parent_context_snapshot_id:context,
    child_context_snapshot_id:context,depth:1,model_calls:1,tool_calls:1,approved_servers:new Set()};
  registry.cancel(parentId,parent.runId());
  const child=registry.startChild(parentSpec,childSpec,async signal=>{await signal.cancelled();throw canceled();});
  waiting.resolve();assert.equal(await parent.wait(),'Canceled');assert.equal(await child.wait(),'Canceled');
});
test('linking_already_started_child_preserves_parent_cancellation',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),waiting=gate();
  const parent=registry.start(parentId,async signal=>{await waiting.promise;assert.ok(signal.isCancelled());throw canceled();});
  const child=registry.start(childId,async signal=>{await signal.cancelled();throw canceled();});
  assert.ok(registry.hasActive(parentId));registry.linkChild(parentId,childId);registry.cancel(parentId,parent.runId());
  waiting.resolve();assert.equal(await parent.wait(),'Canceled');assert.equal(await child.wait(),'Canceled');
  assert.throws(()=>registry.linkChild(parentId,parentId),registryFailure('SubtaskInvalid'));
  assert.throws(()=>registry.linkChild(childId,parentId),registryFailure('SubtaskInvalid'));
});
test('linking_after_parent_cancel_propagates_to_already_started_child',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),waiting=gate();
  const parent=registry.start(parentId,async signal=>{await waiting.promise;assert.ok(signal.isCancelled());throw canceled();});
  const child=registry.start(childId,async signal=>{await signal.cancelled();throw canceled();});
  assert.ok(registry.cancel(parentId,parent.runId()));registry.linkChild(parentId,childId);
  assert.equal(await withinFiveSeconds(child.wait()),'Canceled');waiting.resolve();assert.equal(await parent.wait(),'Canceled');
});
test('completion_remains_visible_while_join_is_locked',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),parentGate=gate(),childGate=gate();
  const parent=registry.start(parentId,async()=>{await parentGate.promise;}),child=registry.start(childId,async()=>{await childGate.promise;});
  // Original parent.0.join mutex and independent completion observation remain an explicit test binding gate.
  const joinGuard=await parent.entry.join.lock();parentGate.resolve();
  await withinFiveSeconds((async()=>{while(!parent.entry.completion.isFinished())await tick();})());
  assert.ok(!registry.hasActive(parentId));assert.throws(()=>registry.linkChild(parentId,childId),registryFailure('SubtaskInvalid'));
  const replacement=registry.start(parentId,async()=>{});joinGuard[Symbol.dispose]();
  assert.equal(await parent.wait(),'Completed');assert.equal(await replacement.wait(),'Completed');
  childGate.resolve();assert.equal(await child.wait(),'Completed');
});
test('linking_to_finished_parent_is_rejected',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),parentGate=gate(),childGate=gate();
  const parent=registry.start(parentId,async()=>{await parentGate.promise;}),child=registry.start(childId,async()=>{await childGate.promise;});
  parentGate.resolve();assert.equal(await parent.wait(),'Completed');
  assert.throws(()=>registry.linkChild(parentId,childId),registryFailure('SubtaskInvalid'));
  childGate.resolve();assert.equal(await child.wait(),'Completed');
});
test('parent_cancellation_propagates_through_two_level_child_lineage',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),grandchildId=conversation(),context=randomUUID(),parentTurn=randomUUID(),waiting=gate();
  const parent=registry.startWithCleanup(parentId,parentTurn,async signal=>{await waiting.promise;assert.ok(signal.isCancelled());throw canceled();},async result=>result);
  const parentSpec:SubtaskSpec={parent_conversation_id:parentId,child_conversation_id:parentId,parent_context_snapshot_id:context,
    child_context_snapshot_id:context,depth:0,model_calls:4,tool_calls:4,approved_servers:new Set()};
  const childSpec:SubtaskSpec={parent_conversation_id:parentId,child_conversation_id:childId,parent_context_snapshot_id:context,
    child_context_snapshot_id:randomUUID(),depth:1,model_calls:2,tool_calls:2,approved_servers:new Set()};
  const grandchildSpec:SubtaskSpec={parent_conversation_id:childId,child_conversation_id:grandchildId,parent_context_snapshot_id:childSpec.child_context_snapshot_id,
    child_context_snapshot_id:randomUUID(),depth:2,model_calls:1,tool_calls:1,approved_servers:new Set()};
  const child=registry.startChild(parentSpec,childSpec,async signal=>{await signal.cancelled();throw canceled();});
  const grandchild=registry.startChild(childSpec,grandchildSpec,async signal=>{await signal.cancelled();throw canceled();});
  assert.ok(registry.cancelTurn(parentId,parentTurn));waiting.resolve();
  assert.equal(await parent.wait(),'Canceled');assert.equal(await child.wait(),'Canceled');assert.equal(await grandchild.wait(),'Canceled');
});
test('completed_lineage_is_pruned_before_new_admission',async()=>{
  const registry=new AgentTaskRegistry(),parentId=conversation(),childId=conversation(),parentGate=gate(),childGate=gate();
  const parent=registry.start(parentId,async()=>{await parentGate.promise;}),child=registry.start(childId,async()=>{await childGate.promise;});
  registry.linkChild(parentId,childId);parentGate.resolve();childGate.resolve();
  assert.equal(await parent.wait(),'Completed');assert.equal(await child.wait(),'Completed');
  const next=registry.start(conversation(),async()=>{});assert.equal(registry.state.children.size,0);
  assert.equal(await next.wait(),'Completed');
});
