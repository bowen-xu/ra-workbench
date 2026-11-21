/** All ten original tests.rs scenarios; original weak-map and timing assertions retained. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as yieldNow, setTimeout as delay} from 'node:timers/promises';
import {DoclingError} from '../../../../src/docling/error.mts';
import {DoclingPreparation, cached} from '../../../../src/docling/preparation.mts';
import {ParseControl} from '../../../../src/docling/task-control.mts';
import {PARSER_REVISION} from '@research-assistant/docling-service/model-resources';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {sqlInteger} from '../../sqlite-values.mts';
import {attachment, fixture, Semaphore, waitForWaiters} from './fixture.mts';

test('concurrent_reading_and_chat_share_one_parse_then_reuse_the_saved_version', async t => {
  const f = await fixture(); t.after(() => f.close());
  const a = f.preparation.ensure(f.store, 'paper', 'pdf');
  const b = f.preparation.prepare(f.store, 'paper', 'pdf', false);
  const release = (async () => {await f.parser.waitStarted(); await waitForWaiters(f.preparation, 2); f.parser.release.add();})();
  const [first, second] = await Promise.all([a, b, release]);
  assert.equal(first.id, second.id);
  assert.equal(f.parser.calls, 1);
  assert.equal((await f.preparation.ensure(f.store, 'paper', 'pdf')).id, first.id);
  assert.equal(f.parser.calls, 1);
  // The Node manager owns live conversions strongly in this same map, then
  // removes them after the final waiter drains. Every retained entry would
  // retain a conversion; an empty map is the original zero-live-owner condition.
  const flights: unknown = Reflect.get(f.preparation, 'flights');
  assert.ok(flights instanceof Map); assert.equal(flights.size, 0);
});

test('cancelling_one_waiter_does_not_restart_the_other_waiters_conversion', async t => {
  const f = await fixture(); t.after(() => f.close());
  const owner = new AbortController();
  const first = f.preparation.ensure(f.store, 'paper', 'pdf', owner.signal);
  const firstCancelled = assert.rejects(first, {kind: 'Cancelled'});
  await f.parser.waitStarted();
  const second = f.preparation.ensure(f.store, 'paper', 'pdf');
  await Promise.race([second.then(() => assert.fail('conversion must still be waiting')), waitForWaiters(f.preparation, 2)]);
  owner.abort();
  await firstCancelled;
  f.parser.release.add();
  await second;
  assert.equal(f.parser.calls, 1);
});

test('stale_parse_is_replaced_and_explicit_reparse_remains_available', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add(3);
  const first = await f.preparation.ensure(f.store, 'paper', 'pdf');
  const hash = 'b'.repeat(64);
  await attachment(f.store, 'paper', 'other', hash);
  await f.db.run("update attachments set content_sha256=?1 where id='pdf'", [hash]);
  const second = await f.preparation.ensure(f.store, 'paper', 'pdf');
  assert.equal(second.contentSha256, hash);
  assert.notEqual(first.id, second.id);
  const forced = await f.preparation.prepare(f.store, 'paper', 'pdf', true);
  assert.notEqual(second.id, forced.id);
  assert.equal(f.parser.calls, 3);
});

test('simultaneous_failures_are_shared_but_a_later_attempt_can_retry', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.fail = true;
  const a = f.preparation.ensure(f.store, 'paper', 'pdf');
  const b = f.preparation.ensure(f.store, 'paper', 'pdf');
  const release = (async () => {await f.parser.waitStarted(); await waitForWaiters(f.preparation, 2); f.parser.release.add();})();
  const [first, second] = await Promise.all([Promise.allSettled([a, b]), release]);
  assert.equal(second, undefined);
  const [left, right] = first;
  assert.equal(left.status, 'rejected'); assert.equal(right.status, 'rejected');
  if (left.status !== 'rejected' || right.status !== 'rejected') assert.fail('both original calls must fail');
  assert.equal(left.reason, right.reason);
  assert.equal(f.parser.calls, 1);
  f.parser.fail = false; f.parser.release.add();
  await f.preparation.ensure(f.store, 'paper', 'pdf');
  assert.equal(f.parser.calls, 2);
});

test('ownership_trash_and_version_changes_are_checked_before_and_after_conversion', async t => {
  const f = await fixture(); t.after(() => f.close());
  await assert.rejects(f.preparation.ensure(f.store, 'unrelated', 'pdf'));
  assert.equal(f.parser.calls, 0);
  const result = assert.rejects(f.preparation.ensure(f.store, 'paper', 'pdf'), {kind: 'Attachment'});
  const modify = (async () => {
    await f.parser.waitStarted();
    const hash = 'b'.repeat(64); await attachment(f.store, 'paper', 'other', hash);
    await f.db.run("update attachments set content_sha256=?1 where id='pdf'", [hash]);
    f.parser.release.add();
  })();
  await Promise.all([result, modify]);
  await f.db.run("update bibliographic_items set trashed_at='now' where id='paper'");
  await assert.rejects(f.preparation.ensure(f.store, 'paper', 'pdf'));
  assert.equal(f.parser.calls, 1);
});

test('partial_success_for_the_current_hash_is_also_reused', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add();
  const run = await f.preparation.ensure(f.store, 'paper', 'pdf');
  await f.db.run("update docling_parse_runs set parse_status='partial_success' where id=?1", [run.id]);
  assert.equal((await f.preparation.ensure(f.store, 'paper', 'pdf')).parseStatus, 'partial_success');
  assert.equal(f.parser.calls, 1);
});

test('model_identity_separates_native_results_from_legacy_and_other_models', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add();
  const legacy = await f.preparation.ensure(f.store, 'paper', 'pdf');
  const hash = legacy.contentSha256;
  // Original cached() observations must not start another parser or mutate the
  // parse history as a way of simulating a cache miss.
  assert.equal(await cached(f.store, 'paper', 'pdf', hash, 'native-model-v1'), null);
  await f.db.run('update docling_parse_runs set raw_response=?1 where id=?2', [
    encodeJsonValue({runtime: {identity: 'native-model-v1'}}), legacy.id,
  ]);
  assert.notEqual(await cached(f.store, 'paper', 'pdf', hash, 'native-model-v1'), null);
  assert.equal(await cached(f.store, 'paper', 'pdf', hash, 'native-model-v2'), null);
  const corrected = `native-model-v1:parser=${PARSER_REVISION}`;
  assert.equal(await cached(f.store, 'paper', 'pdf', hash, corrected), null);
  await f.db.run('update docling_parse_runs set raw_response=?1 where id=?2', [encodeJsonValue({runtime: {identity: corrected}}), legacy.id]);
  assert.notEqual(await cached(f.store, 'paper', 'pdf', hash, corrected), null);
});

test('manual_cancel_detaches_only_its_waiter_and_preserves_shared_progress', async t => {
  const f = await fixture(); t.after(() => f.close()); const observer = new ParseControl();
  const a = assert.rejects(f.preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer), {kind: 'Cancelled'});
  const b = f.preparation.ensure(f.store, 'paper', 'pdf');
  const release = (async () => {
    await f.parser.waitStarted(); await waitForWaiters(f.preparation, 2); observer.cancel(); await yieldNow(); f.parser.release.add();
  })();
  await Promise.all([a, b, release]);
  assert.equal(f.parser.calls, 1);
});

test('cancel_before_preparation_never_starts_a_conversion', async t => {
  const f = await fixture(); t.after(() => f.close()); const observer = new ParseControl(); observer.cancel();
  await assert.rejects(f.preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer), {kind: 'Cancelled'});
  assert.equal(f.parser.calls, 0);
});

test('last_manual_waiter_confirms_cancellation_only_after_the_processing_boundary', async t => {
  const f = await fixture(); t.after(() => f.close());
  const started = new Semaphore(), sawCancel = new Semaphore(), boundary = new Semaphore();
  const preparation = DoclingPreparation.withParser({
    async parse() {throw new Error('controlled dispatch required');},
    async parseControlled(_store, _item, _attachment, control) {
      control.update({stage: 'parsing', completedPages: 1n, totalPages: 12n});
      started.add(); await control.cancelled(); sawCancel.add();
      await boundary.acquire(); throw new DoclingError('Cancelled');
    },
  });
  const observer = new ParseControl();
  const task = preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer);
  // Attach rejection handling immediately while preserving the owned task.
  const outcome = task.then(value => ({ok: true as const, value}), error => ({ok: false as const, error}));
  await started.acquire(); assert.equal(observer.snapshot().completedPages, 1n);
  observer.cancel(); await sawCancel.acquire();
  const clock = new AbortController();
  try {
    const observation = await Promise.race([
      outcome.then(() => 'settled' as const),
      delay(30, 'timeout' as const, {signal: clock.signal}),
    ]);
    assert.equal(observation, 'timeout');
  } finally {clock.abort();}
  boundary.add();
  const result = await outcome;
  assert.equal(result.ok, false);
  if (result.ok) assert.fail('original cancellation must return an error');
  assert.ok(result.error instanceof DoclingError && result.error.kind === 'Cancelled');
  assert.equal(sqlInteger((await f.db.get<{count: unknown}>('select count(*) as count from docling_parse_runs'))?.count), 0n);
});
