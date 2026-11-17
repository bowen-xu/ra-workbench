// Original compaction_hooks/handlers/tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {CompactionHooks, ConcurrentCompactionHooks, CompactionHookResult, type CompactionHookRequest,
  type CompactionHookOutcome, type CompactionHookHandler} from '../../src/context/compaction-hooks.mts';
import type {CompactionPhase} from '../../src/context/compaction-strategy.mts';
import {Barrier, Notify, Observer, hookRequest, uuid} from './compaction-hooks-fixture.mts';
class PhaseHook extends CompactionHooks {
  constructor(readonly phase: CompactionPhase) {super();}
  notify(): void {} async run(): Promise<CompactionHookOutcome> {return 'continue';}
  override acceptsRequest(request: CompactionHookRequest): boolean {return request.phase === this.phase;}
}
class Hook extends CompactionHooks {
  constructor(readonly result: CompactionHookResult, readonly barrier: Barrier, readonly gate: Notify, readonly wait: boolean) {super();}
  notify(): void {} async run(): Promise<CompactionHookOutcome> {throw new Error('unreachable');}
  override async runWithContext(_request: CompactionHookRequest, signal?: AbortSignal): Promise<CompactionHookResult> {
    await this.barrier.wait(); if (this.wait) await this.gate.notified(signal); else this.gate.notifyOne(); return structuredClone(this.result);
  }
}
const handler = (id: number, result: CompactionHookResult, barrier: Barrier, gate: Notify, wait: boolean): CompactionHookHandler =>
  ({id: uuid(id), stage: 'sessionStartCompact', hooks: new Hook(result, barrier, gate, wait)});
test('admission_and_dispatch_select_the_same_request_handlers', async () => {
  const observer = new Observer(), hooks = ConcurrentCompactionHooks.new((['manual', 'mid_turn'] as const).map((phase, index) => ({id: uuid(index + 1), stage: 'preCompact', hooks: new PhaseHook(phase)})), observer);
  for (const [phase, id] of [['manual', 1], ['mid_turn', 2]] as const) {
    const request = {...hookRequest('preCompact'), phase}, selected = hooks.handlerIdsFor(request); assert.deepEqual(selected, [uuid(id)]); observer.events.length = 0;
    assert.equal(await hooks.run(request), 'continue'); assert.equal(observer.events.length, 2); assert.ok(observer.events.every(([id]) => selected.includes(id)));
  }
});
test('concurrent_completion_preserves_configuration_order_and_any_stop', {timeout: 1000}, async () => {
  const observer = new Observer(), collector = new Observer(), barrier = new Barrier(2), gate = new Notify();
  const hooks = ConcurrentCompactionHooks.new([handler(10, {outcome: 'stop', additional_contexts: ['first']}, barrier, gate, true), handler(11, {outcome: 'continue', additional_contexts: ['second']}, barrier, gate, false)], observer);
  const result = await hooks.runWithHandlerObserver(hookRequest('sessionStartCompact'), collector);
  assert.equal(result.outcome, 'stop'); assert.deepEqual(result.additional_contexts, ['first', 'second']);
  assert.deepEqual(observer.events.filter(([, event]) => event.kind === 'completed').map(([id]) => id), [uuid(11), uuid(10)]);
  assert.deepEqual(collector.events, observer.events); assert.deepEqual(hooks.handlerIds('sessionStartCompact'), [uuid(10), uuid(11)]); assert.deepEqual(hooks.handlerIds('preCompact'), []);
});
test('failed_handler_context_is_discarded_without_losing_successful_context', async () => {
  const observer = new Observer(), barrier = new Barrier(2), gate = new Notify();
  const hooks = ConcurrentCompactionHooks.new([handler(10, {outcome: 'failed', additional_contexts: ['untrusted failed output']}, barrier, gate, true), handler(11, {outcome: 'continue', additional_contexts: ['kept']}, barrier, gate, false)], observer);
  const result = await hooks.runWithContext(hookRequest('sessionStartCompact')); assert.equal(result.outcome, 'continue'); assert.deepEqual(result.additional_contexts, ['kept']);
  assert.ok(observer.events.some(([id, event]) => id === uuid(10) && event.kind === 'completed' && event.outcome === 'failed'));
});
test('canceled_invocation_drops_all_started_handlers', async () => {
  const observer = new Observer(), barrier = new Barrier(3), gate = new Notify();
  const hooks = ConcurrentCompactionHooks.new([10, 11].map(id => handler(id, CompactionHookResult.withoutContext('continue'), barrier, gate, true)), observer);
  const controller = new AbortController(), running = hooks.runWithContext(hookRequest('sessionStartCompact'), controller.signal);
  let completed = false; const settled = running.then(() => {completed = true;}, () => {completed = true;});
  await barrier.wait(); assert.equal(completed, false); controller.abort(); await settled;
  for (const id of [10, 11]) {
    assert.equal(observer.events.filter(([actual, event]) => actual === uuid(id) && event.kind === 'started').length, 1);
    assert.equal(observer.events.filter(([actual, event]) => actual === uuid(id) && event.kind === 'completed' && event.outcome === 'canceled').length, 1);
  }
});
test('duplicate_and_nil_handler_identities_are_rejected', () => {
  const observer = new Observer(), barrier = new Barrier(1), gate = new Notify();
  for (const ids of [[0], [10, 10]]) assert.throws(() => ConcurrentCompactionHooks.new(ids.map(id => handler(id, CompactionHookResult.withoutContext('continue'), barrier, gate, false)), observer));
});
test('other_stages_do_not_dispatch_session_start_handlers', async () => {
  const observer = new Observer(), hooks = ConcurrentCompactionHooks.new([handler(10, CompactionHookResult.withoutContext('stop'), new Barrier(2), new Notify(), true)], observer);
  const result = await hooks.runWithContext(hookRequest('preCompact')); assert.equal(result.outcome, 'continue'); assert.deepEqual(observer.events, []);
});
