import { test } from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import { DoclingError } from '../error.mts';
import { DoclingPreparation } from '../preparation.mts';
import { ParseControl } from '../task-control.mts';
import { attachment, fixture, Semaphore } from './test-support.mts';

test('concurrent reading and chat share one parse then reuse saved version', async t => {
  const f = await fixture(); t.after(() => f.close());
  const a = f.preparation.ensure(f.store, 'paper', 'pdf'), b = f.preparation.prepare(f.store, 'paper', 'pdf', false);
  await f.parser.waitStarted(); f.parser.release.add();
  const [first, second] = await Promise.all([a, b]); assert.equal(first.id, second.id); assert.equal(f.parser.calls, 1);
  assert.equal((await f.preparation.ensure(f.store, 'paper', 'pdf')).id, first.id); assert.equal(f.parser.calls, 1);
});
test('cancelling one waiter does not restart other waiters conversion', async t => {
  const f = await fixture(); t.after(() => f.close()); const reader = new AbortController();
  const controls: ParseControl[] = [];
  const preparation = DoclingPreparation.withParser({parse: (...args) => f.parser.parse(...args),
    parseControlled(store, item, attachment, control) { controls.push(control); return f.parser.parse(store, item, attachment); }});
  const first = preparation.ensure(f.store, 'paper', 'pdf', reader.signal);
  const rejected = assert.rejects(first, { kind: 'Cancelled' }); await f.parser.waitStarted();
  const second = preparation.ensure(f.store, 'paper', 'pdf');
  await new Promise<void>(resolve => setImmediate(resolve)); reader.abort();
  await rejected;
  assert.equal(getEventListeners(reader.signal, 'abort').length, 0);
  assert.equal(controls.length, 1); assert.equal(controls[0]?.isCancelled(), false);
  f.parser.release.add(); await second; assert.equal(f.parser.calls, 1);
});
test('stale parse is replaced and explicit reparse remains available', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add(3);
  const first = await f.preparation.ensure(f.store, 'paper', 'pdf'), hash = 'b'.repeat(64);
  await attachment(f.store, 'paper', 'other', hash); await f.db.run("update attachments set content_sha256=?1 where id='pdf'", [hash]);
  const second = await f.preparation.ensure(f.store, 'paper', 'pdf'); assert.equal(second.contentSha256, hash); assert.notEqual(first.id, second.id);
  const forced = await f.preparation.prepare(f.store, 'paper', 'pdf', true); assert.notEqual(second.id, forced.id); assert.equal(f.parser.calls, 3);
});
test('simultaneous failures are shared but later attempt can retry', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.fail = true;
  const a = f.preparation.ensure(f.store, 'paper', 'pdf'), b = f.preparation.ensure(f.store, 'paper', 'pdf');
  const joined = Promise.allSettled([a, b]); await f.parser.waitStarted(); f.parser.release.add();
  const [first, second] = await joined; assert.equal(first.status, 'rejected'); assert.equal(second.status, 'rejected');
  if (first.status === 'rejected' && second.status === 'rejected') assert.equal(first.reason, second.reason);
  assert.equal(f.parser.calls, 1); f.parser.fail = false; f.parser.release.add(); await f.preparation.ensure(f.store, 'paper', 'pdf'); assert.equal(f.parser.calls, 2);
});
test('ownership trash and version changes are checked before and after conversion', async t => {
  const f = await fixture(); t.after(() => f.close()); await assert.rejects(f.preparation.ensure(f.store, 'unrelated', 'pdf')); assert.equal(f.parser.calls, 0);
  const result = f.preparation.ensure(f.store, 'paper', 'pdf'); const rejected = assert.rejects(result, { kind: 'Attachment' });
  await f.parser.waitStarted(); const hash = 'b'.repeat(64); await attachment(f.store, 'paper', 'other', hash);
  await f.db.run("update attachments set content_sha256=?1 where id='pdf'", [hash]); f.parser.release.add(); await rejected;
  await f.db.run("update bibliographic_items set trashed_at='now' where id='paper'");
  await assert.rejects(f.preparation.ensure(f.store, 'paper', 'pdf')); assert.equal(f.parser.calls, 1);
});
test('partial success for current hash is also reused', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add(); const run = await f.preparation.ensure(f.store, 'paper', 'pdf');
  await f.db.run("update docling_parse_runs set parse_status='partial_success' where id=?1", [run.id]);
  assert.equal((await f.preparation.ensure(f.store, 'paper', 'pdf')).parseStatus, 'partial_success'); assert.equal(f.parser.calls, 1);
});
test('model identity separates native results legacy and other parser revisions', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.release.add(); const legacy = await f.preparation.ensure(f.store, 'paper', 'pdf');
  const probe = (identity: string) => DoclingPreparation.withParser({ identity: () => identity,
    async parse() { throw new DoclingError('Request', 'cache miss'); } }).ensure(f.store, 'paper', 'pdf');
  await assert.rejects(probe('native-model-v1'), /cache miss/);
  await f.db.run('update docling_parse_runs set raw_response=?1 where id=?2', [JSON.stringify({ runtime: { identity: 'native-model-v1' } }), legacy.id]);
  assert.equal((await probe('native-model-v1')).id, legacy.id); await assert.rejects(probe('native-model-v2'), /cache miss/);
  const corrected = 'native-model-v1:parser=2'; await assert.rejects(probe(corrected), /cache miss/);
  await f.db.run('update docling_parse_runs set raw_response=?1 where id=?2', [JSON.stringify({ runtime: { identity: corrected } }), legacy.id]);
  assert.equal((await probe(corrected)).id, legacy.id);
});
test('manual cancel detaches only its waiter and preserves shared progress', async t => {
  const f = await fixture(); t.after(() => f.close()); const observer = new ParseControl();
  const a = assert.rejects(f.preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer), { kind: 'Cancelled' });
  const b = f.preparation.ensure(f.store, 'paper', 'pdf'); await f.parser.waitStarted();
  await new Promise<void>(resolve => setImmediate(resolve)); observer.cancel(); f.parser.release.add(); await Promise.all([a, b]); assert.equal(f.parser.calls, 1);
});
test('cancel before preparation never starts conversion', async t => {
  const f = await fixture(); t.after(() => f.close()); const observer = new ParseControl(); observer.cancel();
  await assert.rejects(f.preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer), { kind: 'Cancelled' }); assert.equal(f.parser.calls, 0);
});
test('last manual waiter confirms cancellation only after processing boundary', async t => {
  const f = await fixture(); t.after(() => f.close()); const started = new Semaphore(), sawCancel = new Semaphore(), boundary = new Semaphore();
  const preparation = DoclingPreparation.withParser({ async parse() { throw new Error('controlled dispatch required'); },
    async parseControlled(_store, _item, _attachment, control) {
      control.update({ stage: 'parsing', completedPages: 1n, totalPages: 12n }); started.add(); await control.cancelled(); sawCancel.add();
      await boundary.acquire(); throw new DoclingError('Cancelled');
    } });
  const observer = new ParseControl(); let finished = false;
  const work = preparation.prepareControlled(f.store, 'paper', 'pdf', true, observer).finally(() => { finished = true; });
  const result = assert.rejects(work, { kind: 'Cancelled' }); await started.acquire(); assert.equal(observer.snapshot().completedPages, 1n);
  observer.cancel(); await sawCancel.acquire(); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(finished, false);
  boundary.add(); await result; assert.equal((await f.db.get<{ count: number }>('select count(*) as count from docling_parse_runs'))?.count, 0);
});

test('last abandoned reader drains the shared processing boundary and removes its subscription', {timeout: 5000}, async t => {
  const f = await fixture(); t.after(() => f.close());
  const started = new Semaphore(), sawCancel = new Semaphore(), boundary = new Semaphore(), lateIdentity = new Semaphore();
  let calls = 0, identities = 0;
  const preparation = DoclingPreparation.withParser({async parse() { throw new Error('controlled dispatch required'); },
    identity() { if (++identities === 2) lateIdentity.add(); return null; },
    async parseControlled(_store, _item, _attachment, control) {
      calls++; started.add(); await control.cancelled(); sawCancel.add();
      await boundary.acquire(); throw new DoclingError('Cancelled');
    }});
  const reader = new AbortController(); let finished = false;
  const work = preparation.ensure(f.store, 'paper', 'pdf', reader.signal).finally(() => { finished = true; });
  const result = assert.rejects(work, {kind: 'Cancelled'});
  await started.acquire(); assert.equal(getEventListeners(reader.signal, 'abort').length, 1);
  reader.abort(); await sawCancel.acquire();
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(finished, false);
  const late = assert.rejects(preparation.ensure(f.store, 'paper', 'pdf'), {kind: 'Cancelled'});
  await lateIdentity.acquire();
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(calls, 1);
  boundary.add(); await Promise.all([result, late]);
  assert.equal(calls, 1);
  assert.equal(getEventListeners(reader.signal, 'abort').length, 0);
  assert.equal((await f.db.get<{count: number}>('select count(*) as count from docling_parse_runs'))?.count, 0);
});

test('reader cancellation during identity capture never admits a conversion', async t => {
  const f = await fixture(); t.after(() => f.close());
  const captured = new Semaphore(), release = new Semaphore(); let calls = 0;
  const preparation = DoclingPreparation.withParser({
    async identity() { captured.add(); await release.acquire(); return null; },
    async parse() { calls++; throw new Error('cancelled prefix must not parse'); },
  });
  const reader = new AbortController();
  const result = assert.rejects(preparation.ensure(f.store, 'paper', 'pdf', reader.signal), {kind: 'Cancelled'});
  await captured.acquire(); reader.abort(); release.add(); await result;
  assert.equal(calls, 0); assert.equal(getEventListeners(reader.signal, 'abort').length, 0);
});

test('completed reader removes its external cancellation subscription', async t => {
  const f = await fixture(); t.after(() => f.close()); const reader = new AbortController();
  f.parser.release.add(); await f.preparation.ensure(f.store, 'paper', 'pdf', reader.signal);
  assert.equal(getEventListeners(reader.signal, 'abort').length, 0);
  reader.abort();
  assert.equal((await f.preparation.ensure(f.store, 'paper', 'pdf')).parseStatus, 'success');
  assert.equal(f.parser.calls, 1);
});
