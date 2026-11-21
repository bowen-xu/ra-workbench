import assert from 'node:assert/strict';
import {test as runTest, type TestFn} from 'node:test';
import path from 'node:path';
import {AsyncMutex, AsyncRwLock} from '../../src/storage/synchronization.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';

function test(name: string, action: TestFn) {return runTest(name, {timeout: 3000}, action);}
async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}

test('tryWrite reserves the actual writer immediately and releases only its own lease', async () => {
  const lock = new AsyncRwLock(), first = lock.tryWrite(); assert.ok(first);
  assert.equal(lock.tryWrite(), null); let entered = false;
  const reader = lock.read().then(guard => {entered = true; return guard;});
  await Promise.resolve(); assert.equal(entered, false);
  first.release(); using held = await reader;
  first.release(); first[Symbol.dispose](); assert.equal(lock.tryWrite(), null);
  held.release(); using next = lock.tryWrite(); assert.ok(next);
});

test('failed tryWrite attempts cannot overtake queued writers or their following readers', async () => {
  const lock = new AsyncRwLock(), reading = await lock.read(), order: string[] = [];
  const writer = lock.write().then(guard => {order.push('writer'); return guard;});
  const reader = lock.read().then(guard => {order.push('reader'); return guard;});
  for (let i = 0; i < 128; i++) assert.equal(lock.tryWrite(), null);
  reading.release(); assert.equal(lock.tryWrite(), null);
  using writing = await writer; assert.deepEqual(order, ['writer']);
  writing.release(); assert.equal(lock.tryWrite(), null);
  using later = await reader; assert.deepEqual(order, ['writer', 'reader']);
  later.release(); using free = lock.tryWrite(); assert.ok(free);
});

test('canceling a queued writer does not retain an immediate writer reservation', async () => {
  const lock = new AsyncRwLock(), reading = await lock.read(), controller = new AbortController();
  const pending = lock.write(controller.signal), failure = new Error('synthetic queued writer canceled');
  controller.abort(failure); assert.equal(await rejected(() => pending), failure);
  assert.equal(lock.tryWrite(), null); reading.release();
  using writing = lock.tryWrite(); assert.ok(writing);
});

test('tryAcquire reserves a free mutex synchronously and returns the same protected value', () => {
  const value = {id: 'same-owner'}, lock = new AsyncMutex(value), first = lock.tryAcquire();
  assert.ok(first); assert.equal(first.value, value); assert.equal(lock.tryAcquire(), null);
  first.release(); const second = lock.tryAcquire(); assert.ok(second); assert.equal(second.value, value); second.release();
});

test('an acquire call reserves its queue position before its promise is awaited', async () => {
  const lock = new AsyncMutex('value'), pending = lock.acquire();
  assert.equal(lock.tryAcquire(), null); const guard = await pending; assert.equal(guard.value, 'value'); guard.release();
  using available = lock.tryAcquire(); assert.ok(available);
});

test('failed immediate attempts do not enqueue work or consume the next free lease', async () => {
  const lock = new AsyncMutex('value'), held = lock.tryAcquire(); assert.ok(held);
  for (let i = 0; i < 128; i++) assert.equal(lock.tryAcquire(), null);
  held.release(); using next = await lock.acquire(); assert.equal(next.value, 'value');
});

test('tryAcquire cannot overtake either queued waiter during release handoff', async t => {
  const lock = new AsyncMutex(undefined), held = await lock.acquire(), order: number[] = [];
  const first = lock.acquire().then(guard => {order.push(1); return guard;}), second = lock.acquire().then(guard => {order.push(2); return guard;});
  t.after(async () => {held.release(); (await first).release(); (await second).release();});
  held.release(); assert.equal(lock.tryAcquire(), null);
  const one = await first; assert.deepEqual(order, [1]); assert.equal(lock.tryAcquire(), null);
  one.release(); assert.equal(lock.tryAcquire(), null);
  const two = await second; assert.deepEqual(order, [1, 2]); assert.equal(lock.tryAcquire(), null);
  two.release(); using available = lock.tryAcquire(); assert.ok(available);
});

test('releasing an older guard twice cannot release the next actual owner', async () => {
  const lock = new AsyncMutex(undefined), first = lock.tryAcquire(); assert.ok(first); first.release();
  const second = lock.tryAcquire(); assert.ok(second); first.release(); first[Symbol.dispose]();
  assert.equal(lock.tryAcquire(), null); second[Symbol.dispose](); second.release();
  using third = lock.tryAcquire(); assert.ok(third);
});

test('a tryAcquire guard holds an async waiter until its exact release', async () => {
  const lock = new AsyncMutex(17), first = lock.tryAcquire(); assert.ok(first); let admitted = false;
  const pending = lock.acquire().then(guard => {admitted = true; return guard;});
  await Promise.resolve(); assert.equal(admitted, false); first.release();
  using next = await pending; assert.equal(admitted, true); assert.equal(next.value, 17);
});

test('a free mutex can be immediately reacquired before release microtasks drain', async () => {
  const lock = new AsyncMutex(0), first = await lock.acquire(); first.release();
  const second = lock.tryAcquire(); assert.ok(second); let admitted = false;
  const pending = lock.acquire().then(guard => {admitted = true; return guard;});
  await Promise.resolve(); assert.equal(admitted, false); second.release();
  using last = await pending; assert.equal(admitted, true);
});

test('concurrent async runs retain one value owner and deterministic FIFO across awaits', async () => {
  const value = {count: 0}, lock = new AsyncMutex(value), order: number[] = []; let active = 0, maximum = 0;
  await Promise.all(Array.from({length: 64}, (_, index) => lock.run(async actual => {
    assert.equal(actual, value); active++; maximum = Math.max(maximum, active); const before = actual.count;
    await Promise.resolve(); actual.count = before + 1; order.push(index); active--;
  })));
  assert.equal(maximum, 1); assert.equal(value.count, 64); assert.deepEqual(order, Array.from({length: 64}, (_, i) => i));
  using free = lock.tryAcquire(); assert.ok(free);
});

for (const cause of [undefined, Symbol('original callback unwind'), new Error('synthetic callback failure')]) test(`run releases exactly once and preserves ${String(cause)}`, async () => {
  const lock = new AsyncMutex(undefined);
  assert.equal(await rejected(() => lock.run(async () => {throw cause;})), cause);
  using free = lock.tryAcquire(); assert.ok(free);
});

test('using releases an immediate mutex guard on synchronous failure', () => {
  const lock = new AsyncMutex(undefined), failure = new Error('synthetic synchronous failure');
  assert.throws(() => {using guard = lock.tryAcquire(); assert.ok(guard); throw failure;}, value => value === failure);
  using free = lock.tryAcquire(); assert.ok(free);
});

test('await using releases an acquired guard after an actual await and rejection', async () => {
  const lock = new AsyncMutex(undefined), failure = Symbol('original async unwind');
  assert.equal(await rejected(async () => {await using guard = await lock.acquire(); await Promise.resolve(); throw failure;}), failure);
  using free = lock.tryAcquire(); assert.ok(free);
});

test('independent mutexes do not share busy state', () => {
  const first = new AsyncMutex('first'), second = new AsyncMutex('second');
  using one = first.tryAcquire(); using two = second.tryAcquire(); assert.ok(one && two);
  assert.equal(one.value, 'first'); assert.equal(two.value, 'second');
});

test('RwLock admits a reader group, then its queued writer before later readers', async () => {
  const lock = new AsyncRwLock(), one = await lock.read(), two = await lock.read(), order: string[] = [];
  const writer = lock.write().then(guard => {order.push('writer'); return guard;}), later = lock.read().then(guard => {order.push('reader'); return guard;});
  one.release(); one[Symbol.dispose](); await Promise.resolve(); assert.deepEqual(order, []);
  two[Symbol.dispose](); const writing = await writer; assert.deepEqual(order, ['writer']);
  writing.release(); writing[Symbol.dispose](); using reading = await later; assert.deepEqual(order, ['writer', 'reader']);
});

test('RwLock release admits the next reader group before a later writer', async () => {
  const lock = new AsyncRwLock(), held = await lock.write(), order: string[] = [];
  const first = lock.read().then(g => {order.push('r1'); return g;}), second = lock.read().then(g => {order.push('r2'); return g;}), writer = lock.write().then(g => {order.push('writer'); return g;});
  held.release(); const one = await first, two = await second; assert.deepEqual(order, ['r1', 'r2']);
  one.release(); await Promise.resolve(); assert.deepEqual(order, ['r1', 'r2']); two.release();
  using last = await writer; assert.deepEqual(order, ['r1', 'r2', 'writer']);
});

test('RwLock write disposal releases waiting readers on an original failure', async () => {
  const lock = new AsyncRwLock(), cause = Symbol('original writer unwind');
  assert.equal(await rejected(async () => {await using held = await lock.write(); await Promise.resolve(); throw cause;}), cause);
  using reading = await lock.read(); assert.equal(reading.value, undefined);
});

test('the actual LiteratureTraceService exposes this same host mutex and its shared busy state', async t => {
  const catalog = new RuntimePluginCatalog(path.resolve('.tmp/unused-host-lock-catalog'));
  t.after(() => catalog[Symbol.asyncDispose]());
  const owner = new LiteratureTraceService(catalog); assert.ok(owner.hostMutex instanceof AsyncMutex);
  const held = owner.hostMutex.tryAcquire(); assert.ok(held); assert.equal(owner.hostMutex.tryAcquire(), null);
  const pending = owner.hostMutex.acquire(); held.release(); assert.equal(owner.hostMutex.tryAcquire(), null);
  using next = await pending; assert.equal(next.value, undefined); assert.equal(owner.host, null);
});

test('the actual service stopping error releases a borrowed host lease without poisoning the mutex', async t => {
  const catalog = new RuntimePluginCatalog(path.resolve('.tmp/unused-stopped-host-lock-catalog'));
  t.after(() => catalog[Symbol.asyncDispose]()); const owner = new LiteratureTraceService(catalog); owner.stopping = true;
  const cause = await rejected(() => owner.hostMutex.run(async () => owner.available()));
  assert.ok(cause instanceof NativeHostError); assert.equal(cause.code, 'plugin_host_stopping');
  using free = owner.hostMutex.tryAcquire(); assert.ok(free); assert.equal(owner.host, null);
});

for (const queued of [false, true]) test(`actual decide rejects immediately when another host operation is ${queued ? 'queued' : 'held'}`, async t => {
  const catalog = new RuntimePluginCatalog(path.resolve('.tmp/unused-decide-lock-catalog'));
  t.after(() => catalog[Symbol.asyncDispose]()); const owner = new LiteratureTraceService(catalog);
  const held = await owner.hostMutex.acquire(), waiting = queued ? owner.hostMutex.acquire() : null;
  let hostCalls = 0, observed: unknown;
  const unexpected = LiteratureTraceService.error('synthetic_unexpected_host', 'host must not start while busy');
  t.mock.method(owner, 'ensureHost', async () => {hostCalls++; throw unexpected;});
  if (queued) held.release();
  const pending = owner.decide('original-package', {query: 'original query', row: null}).catch(cause => {observed = cause;});
  try {
    await Promise.resolve();
    assert.ok(observed instanceof NativeHostError, 'busy result must arrive before the existing owner releases');
    assert.equal(observed.code, 'plugin_host_busy'); assert.equal(observed.packageKey, 'original-package');
    assert.equal(hostCalls, 0); assert.equal(owner.host, null);
  } finally {held.release(); if (waiting) (await waiting).release(); await pending;}
  assert.equal(hostCalls, 0); using free = owner.hostMutex.tryAcquire(); assert.ok(free);
});

test('actual decide releases its host guard after a typed host failure and accepts the next request', async t => {
  const catalog = new RuntimePluginCatalog(path.resolve('.tmp/unused-decide-failure-catalog'));
  t.after(() => catalog[Symbol.asyncDispose]()); const owner = new LiteratureTraceService(catalog);
  const cause = LiteratureTraceService.error('synthetic_host_failure', 'synthetic host preparation failed'); let calls = 0;
  t.mock.method(owner, 'ensureHost', async () => {calls++; throw cause;});
  for (let i = 0; i < 2; i++) {
    assert.equal(await rejected(() => owner.decide('same-package', {query: 'original query', row: null})), cause);
    assert.equal(cause.packageKey, 'same-package'); assert.equal(owner.host, null);
    using free = owner.hostMutex.tryAcquire(); assert.ok(free);
  }
  assert.equal(calls, 2);
});
