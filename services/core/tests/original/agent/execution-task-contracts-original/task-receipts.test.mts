import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original tasks/tests.rs first fourteen tests. No task is started by this source-transfer task.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {RunError,ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import {ModelError} from '@research-assistant/agent-core/model';
import {AgentTaskRegistry,MAX_RECENT_RECEIPTS,type TaskReceipt} from '../../../../src/agent/tasks.mts';
import {conversation,gate,canceled,registryFailure,tick,cancelAndWaitScope} from './task-fixture.mts';
const success=async()=>{};
test('turn_lookup_does_not_identify_an_unadmitted_checker_as_owner',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),turn=randomUUID(),claimed={value:false},waiting=gate();
  const task=registry.startWithCleanupClaim(id,turn,claimed,async()=>{await waiting.promise;},async result=>result);
  assert.equal(registry.findTurnReceipt(id,turn),null);claimed.value=true;
  assert.equal(registry.findTurnReceipt(id,turn)?.runId(),task.runId());waiting.resolve();assert.equal(await task.wait(),'Completed');
});
test('proven_turn_discovers_only_its_unambiguous_original_owner',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),turn=randomUUID();
  const original=registry.startWithCleanupClaim(id,turn,{value:true},success,async result=>result);
  assert.equal(registry.findTurnReceipt(id,turn)?.runId(),original.runId());
  assert.equal(registry.findTurnReceipt(conversation(),turn),null);assert.equal(registry.findTurnReceipt(id,randomUUID()),null);
  assert.equal(await original.wait(),'Completed');
  const later=registry.startWithCleanupClaim(id,randomUUID(),{value:true},success,async result=>result);
  assert.equal(await later.wait(),'Completed');assert.equal(registry.findTurnReceipt(id,turn)?.runId(),original.runId());
  const duplicate=registry.startWithCleanupClaim(id,turn,{value:true},success,async result=>result);
  assert.equal(registry.findTurnReceipt(id,turn),null);assert.equal(await duplicate.wait(),'Completed');
});
test('exact_receipt_survives_later_admission_and_idle_reservation',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),turn=randomUUID();
  let old:TaskReceipt|null=registry.startWithCleanup(id,turn,async()=>{throw new RunError('Model',new ModelError('PersistenceDiagnostic',{
    conversation_id:id,phase:'write',safe_cause:'sql_write_failed',sqlite_extended_code:1811}));},async result=>result);
  assert.equal(await old.wait(),'RecoveryRequired');const oldRun=old.runId();
  // Rust drop(receipt) leaves the supervisor's exact owner alive.
  old=null;
  const reservation=registry.reserveIdle(conversation());reservation[Symbol.dispose]();
  const newer=registry.start(id,success);assert.equal(await newer.wait(),'Completed');
  const found=registry.findReceipt(id,oldRun);assert.ok(found);old=found;assert.equal(old.turnId(),turn);
  const observation=await old.observe();assert.equal(observation.completion,'RecoveryRequired');assert.ok(observation.diagnostic);
  const diagnostic=observation.diagnostic.toValue();assert.equal(record(must(diagnostic)).sqliteExtendedCode,1811n);assert.equal(record(must(diagnostic)).conversationId,id);
  assert.equal(registry.findReceipt(conversation(),oldRun),null);assert.equal(registry.findReceipt(id,randomUUID()),null);
});
test('recent_receipts_are_bounded_and_eviction_is_not_a_completion_claim',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),first=registry.start(id,success),firstId=first.runId();
  assert.equal(await first.wait(),'Completed');
  for(let i=0;i<=MAX_RECENT_RECEIPTS;i++)assert.equal(await registry.start(id,success).wait(),'Completed');
  assert.equal(registry.findReceipt(id,firstId),null);assert.equal(registry.state.recent.length,MAX_RECENT_RECEIPTS);
  assert.equal(await first.wait(),'Completed');
});
test('exact_receipt_lookup_reports_pending_without_waiting_for_the_owner',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),waiting=gate();
  const original=registry.start(id,async()=>{await waiting.promise;});
  const found=registry.findReceipt(id,original.runId());assert.ok(found);assert.ok(!found.isFinished());
  waiting.resolve();assert.equal(await found.wait(),'Completed');assert.ok(found.isFinished());
});
test('scoped_drain_after_an_admission_fence_preserves_other_task_owners',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation();
  const owned=registry.start(id,async signal=>{await signal.cancelled();throw canceled();});
  const otherId=conversation(),waiting=gate();
  const other=registry.start(otherId,async signal=>{await waiting.promise;assert.ok(!signal.isCancelled());});
  assert.deepEqual(await cancelAndWaitScope(registry,[id]),[[id,'Canceled']]);assert.equal(await owned.wait(),'Canceled');
  assert.ok(registry.hasActive(otherId));assert.equal(await registry.start(conversation(),success).wait(),'Completed');
  waiting.resolve();assert.equal(await other.wait(),'Completed');
});
test('one_task_per_conversation_and_stale_stop_is_fenced',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation();let waiting=gate();const firstGate=waiting;
  const first=registry.start(id,async signal=>{await firstGate.promise;assert.ok(signal.isCancelled());throw canceled();});
  assert.throws(()=>registry.start(id,success),registryFailure('Active'));
  assert.ok(!registry.cancel(id,randomUUID()));assert.ok(registry.cancel(id,first.runId()));waiting.resolve();
  assert.equal(await first.wait(),'Canceled');waiting=gate();const nextGate=waiting;
  const next=registry.start(id,async signal=>{await nextGate.promise;assert.ok(!signal.isCancelled());});
  assert.notEqual(first.runId(),next.runId());assert.ok(!registry.cancel(id,first.runId()));waiting.resolve();
  assert.equal(await next.wait(),'Completed');assert.equal(await first.wait(),'Canceled');
});
test('dropping_receipt_keeps_task_owned_and_other_conversations_can_run',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),waiting=gate(),completed=gate();
  {registry.start(id,async signal=>{await waiting.promise;assert.ok(!signal.isCancelled());completed.resolve();});}
  assert.throws(()=>registry.start(id,success),registryFailure('Active'));
  assert.equal(await registry.start(conversation(),success).wait(),'Completed');waiting.resolve();await completed.promise;await registry.shutdown();
});
test('shutdown_waiter_can_be_canceled_without_losing_task_or_reopening_admission',async()=>{
  const registry=new AgentTaskRegistry(),waiting=gate();
  const receipt=registry.start(conversation(),async signal=>{await waiting.promise;assert.ok(signal.isCancelled());throw canceled();});
  let shutdown:ReturnType<AgentTaskRegistry['shutdown']>|null=registry.shutdown(),settled=false;
  void shutdown.then(()=>{settled=true;},()=>{settled=true;});await tick();assert.ok(!settled);
  shutdown=null; // Drop the caller's wait; registry still owns started cleanup and admission fence.
  assert.throws(()=>registry.start(conversation(),success),registryFailure('Closing'));
  waiting.resolve();const results=await registry.shutdown();assert.equal(results.length,1);assert.equal(results[0]![1],'Canceled');
  assert.equal(await receipt.wait(),'Canceled');
});
test('persistence_failure_and_panic_require_reconciliation',async()=>{
  const registry=new AgentTaskRegistry();
  const failed=registry.start(conversation(),async()=>{throw new RunError('EventSink');});assert.equal(await failed.wait(),'RecoveryRequired');
  const detail=ToolOutcomeDiagnostic.tryFromValue({code:'TOOL_RECEIPT_UNCONFIRMED',phase:'result-ack',safeCause:'owner_ack_failed'});
  const detailed=registry.start(conversation(),async()=>{throw new RunError('EventSinkDiagnostic',detail);});
  assert.equal(await detailed.wait(),'RecoveryRequired');const observed=await detailed.observe();
  assert.equal(observed.completion,'RecoveryRequired');assert.ok(observed.diagnostic);assert.equal(record(must(observed.diagnostic.toValue())).code,'TOOL_RECEIPT_UNCONFIRMED');
  const accounting=registry.start(conversation(),async()=>{throw new RunError('Model',new ModelError('PersistenceDiagnostic',{
    conversation_id:'00000000-0000-0000-0000-000000000001',phase:'commit',safe_cause:'sql_commit_outcome_unknown',sqlite_extended_code:787}));});
  assert.equal(await accounting.wait(),'RecoveryRequired');const accountObservation=await accounting.observe();assert.ok(accountObservation.diagnostic);
  assert.equal(record(must(accountObservation.diagnostic.toValue())).sqliteExtendedCode,787n);
  assert.equal(await registry.start(conversation(),async()=>{throw new RunError('ToolOutcomeUnknown');}).wait(),'RecoveryRequired');
  assert.equal(await registry.start(conversation(),async()=>{throw new Error('synthetic task panic');}).wait(),'RecoveryRequired');
  assert.equal(await registry.start(conversation(),async()=>{throw new RunError('ToolRejected');}).wait(),'Failed');
  const original=await detailed.observe();assert.ok(original.diagnostic);
  assert.equal(record(must(original.diagnostic.toValue())).phase,'result-ack',"a later task must not replace the original receipt's diagnosis");await registry.shutdown();
});
test('structured_unknown_reaches_the_original_supervisor_cleanup_as_recovery_required',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),turn=randomUUID(),request=randomUUID();
  const detail=ToolOutcomeDiagnostic.tryFromValue({code:'TEXT_PATCH_JOURNAL_UNCONFIRMED',conversationId:id,requestId:request,turnId:turn,
    phase:'call-terminal',safeCause:'journal_sql_failed',sqliteCode:'ConstraintViolation',sqliteExtendedCode:1811n});
  const received=gate<string>();
  const receipt=registry.startWithCleanup(id,turn,async()=>{throw new RunError('ToolOutcomeUnknownDiagnostic',detail);},async completion=>{received.resolve(completion);return completion;});
  assert.equal(await received.promise,'RecoveryRequired');assert.equal(await receipt.wait(),'RecoveryRequired');assert.equal(await receipt.wait(),'RecoveryRequired');
  assert.equal(await registry.start(id,async()=>{throw new RunError('ToolRejected');}).wait(),'Failed');await registry.shutdown();
});
test('cleanup_panic_keeps_original_diagnostic_and_recovery_status',async()=>{
  const registry=new AgentTaskRegistry(),detail=ToolOutcomeDiagnostic.tryFromValue({code:'context_persistence_failure',phase:'commit',safeCause:'sql_commit_outcome_unknown'});
  const receipt=registry.startWithCleanup(conversation(),randomUUID(),async()=>{throw new RunError('EventSinkDiagnostic',detail);},async()=>{throw new Error('synthetic cleanup panic');});
  const observed=await receipt.observe();assert.equal(observed.completion,'RecoveryRequired');assert.ok(observed.diagnostic);
  assert.equal(record(must(observed.diagnostic.toValue())).code,'context_persistence_failure');await registry.shutdown();
});
test('missing_runtime_returns_error_without_poisoning_registry',()=>{
  const registry=new AgentTaskRegistry(null);assert.throws(()=>registry.start(conversation(),success),registryFailure('Unavailable'));
  assert.doesNotThrow(()=>registry.reserveIdle(conversation())[Symbol.dispose]()); // The same registry remains usable after missing-runtime rejection.
});
test('cleanup_keeps_admission_reserved_until_reconciliation_finishes',async()=>{
  const registry=new AgentTaskRegistry(),id=conversation(),entered=gate(),waiting=gate();
  const receipt=registry.startWithCleanup(id,null,success,async result=>{entered.resolve();await waiting.promise;return result;});
  await entered.promise;assert.throws(()=>registry.start(id,success),registryFailure('Active'));
  registry.cancel(id,receipt.runId());waiting.resolve();assert.equal(await receipt.wait(),'Completed');
});
