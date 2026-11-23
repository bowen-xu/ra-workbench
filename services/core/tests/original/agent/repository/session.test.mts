import {defined} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original App agent/repository/session_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {randomUUID} from 'node:crypto';
import {DurableConversation, SessionError} from '@research-assistant/agent-core/session'; import type {HistoryQuery, HistoryPage} from '@research-assistant/agent-core/conversation'; import type {AgentEvent} from '@research-assistant/agent-core/protocol';
import {event, start, lease, repositorySetup, uuid} from './session-fixture.mts';
const code = (expected: SessionError['code']) => (error: unknown): boolean => error instanceof SessionError && error.code === expected;
test('invalid_batch_is_rejected_before_storage_or_projection_changes', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  const invalid = event(f.id, 3n, {type: 'turnFinished', turnId: uuid(2), outcome: 'completed'});
  await assert.rejects(session.commit([start(f.id), invalid])); assert.equal(session.projection().seq(), 0n); assert.equal(session.needsRecovery(), false);
  assert.equal(Number((await f.connection.get('select count(*) as count from agent_items'))?.count), 0);
  assert.equal((await session.commit([start(f.id)])).watermark, 1n); session[Symbol.dispose]();
});
test('failed_flush_publishes_nothing_and_requires_reopening_before_new_writes', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  await f.connection.exec("create trigger fail_event before insert on agent_items begin select raise(abort, 'injected'); end;");
  await assert.rejects(session.commit([start(f.id)]), code('Storage')); assert.equal(session.projection().seq(), 0n); assert.equal(session.needsRecovery(), true);
  await assert.rejects(session.commit([start(f.id)]), code('RecoveryRequired')); session[Symbol.dispose]();
  await f.connection.exec('drop trigger fail_event;'); const restored = await DurableConversation.resume(f.store, lease(f.id));
  assert.equal(restored.projection().seq(), 0n); const receipt = await restored.commit([start(f.id)]);
  assert.equal(receipt.events.length, 1); assert.equal(restored.projection().seq(), receipt.watermark); restored[Symbol.dispose]();
});
test('canceling_commit_keeps_recovery_barrier_even_if_owner_remains_alive', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  const guard = await f.database.raw.acquire(), controller = new AbortController();
  // Original holds the real SQL mutex, polls the commit once, then drops only its Future.
  // The operation signal must reach the real store Ticket before its begin gate; pending integration is recorded.
  const pending = session.commit([start(f.id)], controller.signal);
  await Promise.resolve(); controller.abort(); await assert.rejects(pending, {name: 'AbortError'}); guard.release();
  assert.equal(session.needsRecovery(), true); assert.equal(session.projection().seq(), 0n);
  await assert.rejects(session.commit([start(f.id)]), code('RecoveryRequired')); session[Symbol.dispose]();
  const recovered = await DurableConversation.resume(f.store, lease(f.id)); assert.equal(recovered.projection().seq(), 0n); recovered[Symbol.dispose]();
});
test('recovery_marks_active_turn_interrupted_once_without_reexecuting_it', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  await session.commit([start(f.id)]); session[Symbol.dispose](); const recovered = await DurableConversation.resume(f.store, lease(f.id));
  assert.equal(recovered.projection().activeTurn(), uuid(2)); const receipt = await recovered.interruptRecoveredTurn(randomUUID(), 1n);
  assert.equal(receipt?.watermark, 2n); assert.equal(await recovered.interruptRecoveredTurn(randomUUID(), 2n), null); recovered[Symbol.dispose]();
  const restored = await DurableConversation.resume(f.store, lease(f.id)); assert.equal(restored.projection().turn(uuid(2))?.outcome, 'interrupted'); restored[Symbol.dispose]();
});
test('resume_replays_all_pages_before_allowing_new_commits', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  await session.commit([start(f.id)]);
  for (const [from, to] of [[2, 302], [302, 602]] as const) {
    const batch = []; for (let seq: number = from; seq < to; seq++) batch.push(event(f.id, BigInt(defined(seq)), {type: 'phaseChanged', turnId: uuid(2), phase: 'runningModel'}));
    await session.commit(batch);
  }
  const expected = session.projection().clone(); session[Symbol.dispose](); const controller = new AbortController(), signals: (AbortSignal | undefined)[] = [], history = f.store.history.bind(f.store);
  t.mock.method(f.store, 'history', async (query: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage<AgentEvent>> => {signals.push(signal); return history(query, signal);});
  const recovered = await DurableConversation.resume(f.store, lease(f.id), controller.signal);
  assert.ok(signals.length > 1 && signals.every(signal => signal === controller.signal));
  assert.ok(recovered.projection().equals(expected)); assert.equal((await recovered.interruptRecoveredTurn(randomUUID(), 0n))?.watermark, 602n); recovered[Symbol.dispose]();
});
test('recovery_preserves_a_terminal_diagnostic_if_the_process_stopped_before_turn_finished', async t => {
  const f = await repositorySetup(); t.after(f.close); const session = await DurableConversation.create(f.store, lease(f.id));
  await session.commit([start(f.id), event(f.id, 2n, {type: 'turnFailed', turnId: uuid(2), error: 'run budget exhausted', category: 'admission'})]); session[Symbol.dispose]();
  const recovered = await DurableConversation.resume(f.store, lease(f.id)); await recovered.interruptRecoveredTurn(randomUUID(), 1n);
  assert.equal(await recovered.interruptRecoveredTurn(randomUUID(), 2n), null); recovered[Symbol.dispose]();
  const restored = await DurableConversation.resume(f.store, lease(f.id));
  const turn = restored.projection().turn(uuid(2)); assert.equal(turn?.outcome, 'failed');
  assert.deepEqual(turn?.failure, ['run budget exhausted', 'admission']); restored[Symbol.dispose]();
});
