import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Writable} from 'node:stream';
import {setImmediate} from 'node:timers/promises';
import {bridge, requestStarted} from '../original/ai/catalog-original/bridge-fixture.mts';
import {readMessage} from '../../src/ai/codex-app-server/process-reader.mts';
import {accountStatusFromProbes} from '../../src/ai/codex-app-server.mts';
import {AiError} from '../../src/ai/error.mts';

test('original paired account probes retain failure identity and only expose account metadata', () => {
  const failure = new AiError('TemporaryUnavailable');
  assert.throws(() => accountStatusFromProbes({ok: false, error: failure}, null), error => error === failure);
  const account = {account: {type: 'chatgpt', email: 'synthetic@example.invalid', planType: 'fixture'}};
  const absent = accountStatusFromProbes({ok: true, value: account}, null);
  assert.equal(absent.runtimeAvailable, true); assert.equal(absent.configured, false);
  const credential = {authMethod: 'chatgpt', requiresOpenaiAuth: true, authToken: 'synthetic-token'};
  const configured = accountStatusFromProbes({ok: true, value: account}, credential);
  assert.deepEqual(configured, {runtimeAvailable: true, configured: true, authType: 'chatgpt', email: 'synthetic@example.invalid', planType: 'fixture'});
  const unbound = accountStatusFromProbes({ok: false, error: failure}, credential);
  assert.equal(unbound.runtimeAvailable, true); assert.equal(unbound.configured, false); assert.equal(unbound.email, null);
  const opaque = accountStatusFromProbes({ok: true, value: {ok: false, error: 'opaque response field'}}, null);
  assert.equal(opaque.runtimeAvailable, true); assert.equal(opaque.configured, false);
});

test('an already canceled bridge request never registers or writes to the actual stream', async t => {
  const manager = bridge('pre-canceled'), writes: string[] = [];
  t.after(() => manager[Symbol.asyncDispose]());
  const stdin = new Writable({write(chunk: Buffer, _encoding, callback) {writes.push(chunk.toString()); callback();}});
  t.after(() => {stdin.destroy();}); manager.process.stdin = stdin;
  const controller = new AbortController(); controller.abort();
  await assert.rejects(requestStarted(manager, 'test', null, 30_000, controller.signal), error => error === controller.signal.reason);
  assert.equal(manager.pending.size, 0); assert.deepEqual(writes, []);
});

test('a canceled queued bridge write never sends later and the same owner accepts the next request', async t => {
  const manager = bridge('queued-cancellation'), writes: string[] = [], sent = Promise.withResolvers<string>();
  t.after(() => manager[Symbol.asyncDispose]());
  const stdin = new Writable({write(chunk: Buffer, _encoding, callback) {
    const text = chunk.toString(); writes.push(text); sent.resolve(text); callback();
  }});
  t.after(() => {stdin.destroy();}); manager.process.stdin = stdin;
  const held = await manager.processLock.lock(), controller = new AbortController();
  try {
    const canceled = requestStarted(manager, 'canceled', null, 30_000, controller.signal);
    const rejected = assert.rejects(canceled, error => error === controller.signal.reason);
    assert.equal(manager.pending.size, 1); controller.abort(); await rejected;
    assert.equal(manager.pending.size, 0); assert.deepEqual(writes, []);
  } finally {await held[Symbol.asyncDispose]();}
  const next = requestStarted(manager, 'live', null, 30_000), bytes = await sent.promise;
  const parsed: unknown = JSON.parse(bytes);
  assert.ok(typeof parsed === 'object' && parsed !== null && 'id' in parsed && typeof parsed.id === 'number');
  assert.equal(await readMessage(manager, manager.process.generation, {id: parsed.id, result: 'original-owner'}), true);
  assert.equal(await next, 'original-owner'); assert.equal(manager.pending.size, 0);
  assert.equal(writes.length, 1); assert.ok(bytes.includes('live')); assert.ok(!bytes.includes('canceled'));
});

test('canceling an accepted pipe write drops its request but retains the physical process lease', async t => {
  const manager = bridge('accepted-write'), accepted = Promise.withResolvers<void>();
  t.after(() => manager[Symbol.asyncDispose]());
  let finish: (() => void) | undefined;
  const stdin = new Writable({write(_chunk, _encoding, callback) {finish = callback; accepted.resolve();}});
  t.after(() => {stdin.destroy();}); manager.process.stdin = stdin;
  const controller = new AbortController(), request = requestStarted(manager, 'accepted', null, 30_000, controller.signal);
  const rejected = assert.rejects(request, error => error === controller.signal.reason);
  try {
    await accepted.promise; controller.abort(); await rejected;
    assert.equal(manager.pending.size, 0);
    let acquired = false;
    const nextLease = manager.processLock.lock().then(lease => {acquired = true; return lease;});
    // Flush microtasks while the controlled physical callback cannot complete.
    await setImmediate(); assert.equal(acquired, false);
    assert.ok(finish); finish(); finish = undefined;
    await using lease = await nextLease; assert.equal(acquired, true);
  } finally {finish?.();}
});
