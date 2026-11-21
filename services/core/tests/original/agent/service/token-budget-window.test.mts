// Original App agent/service/tests/token_budget_window.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {randomUUID} from 'node:crypto';
import {DurableConversation, SessionError} from '@research-assistant/agent-core/session';
import {StoreError} from '@research-assistant/agent-core/conversation';
import {TokenBudgetPolicy, defaultTokenBudgetSettings, type TokenBudgetStatus} from '@research-assistant/agent-core/context/token-budget';
import {serviceSetup, serviceStart as start, event, uuid} from '../repository/session-fixture.mts';
import type {AgentSessionService} from '../../../../src/agent/service.mts';
function policy(): TokenBudgetPolicy {return TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), reminder_threshold_tokens: 20n,
  reminder_message_template: 'remaining {n_remaining}', auto_compact_fallback_prompt: 'save progress', auto_compact_fallback_buffer_tokens: 50n});}
function status(): TokenBudgetStatus {return {active_context_tokens: 100n, auto_compact_scope_tokens: 100n, auto_compact_scope_limit: 100n,
  full_context_window_limit: 200n, base_window_tokens_remaining: 0n, full_context_window_limit_reached: false, token_limit_reached: false};}
/** The original service Slot mutex guards the real session for the entire operation. */
async function withSession<Result>(service: AgentSessionService, id: string, action: (session: DurableConversation) => Result | Promise<Result>): Promise<Result> {
  using handle = service.slot(id, false);
  const owner = await handle.lock();
  try {assert.notEqual(owner.owner.value, null); if (owner.owner.value === null) throw new Error('session is not open'); return await action(owner.owner.value);}
  finally {owner.release();}
}
test('persisted_claim_requires_acknowledgement_and_ambiguous_writes_fence_the_owner', async t => {
  for (const outcome of ['success', 'error', 'cancel']) {
    const fixture = await serviceSetup(); t.after(fixture.close); const {service, id} = fixture;
    await service.create(id); await service.commit(id, [start(id)]);
    await withSession(service, id, async session => {
      const turn = uuid(2), window = uuid(100); session.restoreTokenBudgetWindow(turn, 0n, window, null, window);
      const prepared = session.preparePostSamplingTokenBudget(turn, window, policy(), status(), false);
      if (outcome === 'cancel') {
        const gate = Promise.withResolvers<void>(), controller = new AbortController();
        const write = session.persistPostSamplingTokenBudget(turn, prepared, () => gate.promise, controller.signal);
        await Promise.resolve(); controller.abort(); await assert.rejects(write, {name: 'AbortError'});
      } else {
        const write = session.persistPostSamplingTokenBudget(turn, prepared, async () => {
          if (outcome === 'error') throw new SessionError('Storage', new StoreError('Unavailable'));
        });
        if (outcome === 'error') await assert.rejects(write); else await write;
      }
      assert.equal(session.needsRecovery(), outcome !== 'success');
      if (outcome === 'success') {
        const next = session.preparePostSamplingTokenBudget(turn, window, policy(), status(), true);
        assert.equal(next.decision().reminder, null); assert.equal(next.decision().fallback, null);
      } else {
        assert.throws(() => session.preparePostSamplingTokenBudget(turn, window, policy(), status(), true));
        assert.throws(() => session.requestNewContextWindow(turn));
      }
    });
  }
});
test('prepared_claim_is_bound_to_its_writer_lease_not_only_turn_and_window', async t => {
  const fixture = await serviceSetup(); t.after(fixture.close); const {service, id: firstId} = fixture;
  const secondId = randomUUID(), turn = uuid(2), window = uuid(100);
  for (const id of [firstId, secondId]) {
    await service.create(id); await service.commit(id, [start(id)]);
    await withSession(service, id, session => session.restoreTokenBudgetWindow(turn, 0n, window, null, window));
  }
  const prepared = await withSession(service, firstId, session => session.preparePostSamplingTokenBudget(turn, window, policy(), status(), false));
  await withSession(service, secondId, session => {
    assert.throws(() => session.commitPostSamplingTokenBudget(turn, prepared));
    const fresh = session.preparePostSamplingTokenBudget(turn, window, policy(), status(), false); assert.notEqual(fresh.decision().reminder, null);
  });
});
test('prepared_claim_cannot_cross_turn_ownership_and_failed_write_leaves_it_due', async t => {
  const fixture = await serviceSetup(); t.after(fixture.close); const {service, id} = fixture;
  await service.create(id); await service.commit(id, [start(id)]); const first = uuid(100), turn = uuid(2);
  const prepared = await withSession(service, id, session => {
    session.restoreTokenBudgetWindow(turn, 0n, first, null, first);
    const failed = session.preparePostSamplingTokenBudget(turn, first, policy(), status(), false); assert.notEqual(failed.decision().reminder, null);
    // Abandon this prepared value without committing its transition, as the source drops it.
    return session.preparePostSamplingTokenBudget(turn, first, policy(), status(), false);
  });
  await service.commit(id, [event(id, 2n, {type: 'turnFinished', turnId: turn, outcome: 'completed'})]);
  const next = uuid(20), template = start(id).payload(); assert.equal(template.type, 'turnStarted');
  if (template.type !== 'turnStarted') throw new Error('start');
  await service.commit(id, [event(id, 3n, {...template, turnId: next})]);
  await withSession(service, id, session => {
    assert.throws(() => session.commitPostSamplingTokenBudget(next, prepared));
    const fresh = session.preparePostSamplingTokenBudget(next, first, policy(), status(), false);
    assert.notEqual(fresh.decision().reminder, null); assert.notEqual(fresh.decision().fallback, null);
    const committed = session.commitPostSamplingTokenBudget(next, fresh); assert.notEqual(committed.reminder, null); assert.notEqual(committed.fallback, null);
    const once = session.preparePostSamplingTokenBudget(next, first, policy(), status(), false); assert.equal(once.decision().reminder, null); assert.equal(once.decision().fallback, null);
  });
});
test('ended_turn_does_not_reset_claims_but_reopening_owner_does', async t => {
  const fixture = await serviceSetup(); t.after(fixture.close); const {service, id} = fixture;
  await service.create(id); const first = uuid(100), template = start(id).payload(); assert.equal(template.type, 'turnStarted');
  if (template.type !== 'turnStarted') throw new Error('start');
  for (const [offset, turn] of [[0, uuid(2)], [2, uuid(20)], [4, uuid(21)]] as const) {
    await service.commit(id, [event(id, BigInt(offset + 1), {...template, turnId: turn})]);
    await withSession(service, id, session => {
      session.restoreTokenBudgetWindow(turn, 0n, first, null, first);
      const decision = session.postSamplingTokenBudget(turn, first, policy(), status(), false);
      assert.equal(decision.reminder !== null, offset !== 2); assert.equal(decision.fallback !== null, offset !== 2);
    });
    await service.commit(id, [event(id, BigInt(offset + 2), {type: 'turnFinished', turnId: turn, outcome: 'completed'})]);
    await withSession(service, id, session => assert.throws(() => session.postSamplingTokenBudget(turn, first, policy(), status(), true)));
    if (offset === 2) {await service.releaseIdle(id); await service.open(id);}
  }
});
test('session_window_claims_survive_repeat_preparation_and_failed_identity_changes', async t => {
  const fixture = await serviceSetup(); t.after(fixture.close); const {service, id} = fixture;
  await service.create(id); await service.commit(id, [start(id)]);
  await withSession(service, id, session => {
    const turn = uuid(2), first = uuid(100), next = uuid(101);
    session.requestNewContextWindow(turn); session.restoreTokenBudgetWindow(turn, 0n, first, null, first);
    const ended = session.postSamplingTokenBudget(turn, first, policy(), status(), false);
    assert.equal(ended.rollover, false); assert.notEqual(ended.reminder, null); assert.notEqual(ended.fallback, null);
    const requested = session.postSamplingTokenBudget(turn, first, policy(), status(), true);
    assert.equal(requested.rollover, true); assert.equal(requested.reminder, null); assert.equal(requested.fallback, null);
    session.restoreTokenBudgetWindow(turn, 0n, first, null, first);
    const repeated = session.postSamplingTokenBudget(turn, first, policy(), status(), true); assert.equal(repeated.rollover, false); assert.equal(repeated.reminder, null); assert.equal(repeated.fallback, null);
    assert.throws(() => session.advanceTokenBudgetWindow(turn, next, first));
    assert.throws(() => session.restoreTokenBudgetWindow(turn, 1n, first, first, next));
    assert.throws(() => session.postSamplingTokenBudget(randomUUID(), first, policy(), status(), true));
    const unchanged = session.postSamplingTokenBudget(turn, first, policy(), status(), true); assert.equal(unchanged.reminder, null); assert.equal(unchanged.fallback, null);
    session.advanceTokenBudgetWindow(turn, first, next); session.restoreTokenBudgetWindow(turn, 1n, first, first, next);
    assert.throws(() => session.postSamplingTokenBudget(turn, first, policy(), status(), true));
    const advanced = session.postSamplingTokenBudget(turn, next, policy(), status(), true); assert.notEqual(advanced.reminder, null); assert.notEqual(advanced.fallback, null);
    session.requestNewContextWindow(turn); assert.equal(session.takeNewContextWindowRequest(turn), true); assert.equal(session.takeNewContextWindowRequest(turn), false);
    session.requestNewContextWindow(turn); session.clearNewContextWindowRequest(); assert.equal(session.takeNewContextWindowRequest(turn), false);
  });
});
