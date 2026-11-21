import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {access} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {test} from 'node:test';
import {AsyncRwLock} from '../../src/storage/synchronization.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {OriginalNativePreviewService} from '../original/runtime-plugins/native/service-original-node.mts';
import {fixture} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {timeout} from '../original/runtime-plugins/native/service-original-fixture.mts';
import {script, READ_REQUEST, SUCCESS, SHUTDOWN} from '../original/runtime-plugins/native/transport-original-fixture.mts';

test('pre-canceled read and write requests do not reserve a lock position', async () => {
  const lock = new AsyncRwLock(), reason = new Error('before admission'), signal = AbortSignal.abort(reason);
  await assert.rejects(lock.read(signal), cause => cause === reason);
  await assert.rejects(lock.write(signal), cause => cause === reason);
  assert.ok(lock.isIdle()); const guard = await lock.write(); guard.release(); assert.ok(lock.isIdle());
});

test('canceling a queued writer releases its barrier without releasing the active reader', async () => {
  const lock = new AsyncRwLock(), held = await lock.read(), controller = new AbortController(), reason = new Error('writer canceled');
  const writing = lock.write(controller.signal), rejected = assert.rejects(writing, cause => cause === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  const later = lock.read(); controller.abort(reason); await rejected;
  const reader = await timeout(later); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  reader.release(); assert.equal(lock.isIdle(), false); held.release(); assert.ok(lock.isIdle());
});

test('canceling a queued reader preserves the following writer priority and releases listeners', async () => {
  const lock = new AsyncRwLock(), held = await lock.write(), controller = new AbortController(), reason = new Error('reader canceled'), order: string[] = [];
  const canceled = lock.read(controller.signal), rejected = assert.rejects(canceled, cause => cause === reason);
  const writing = lock.write().then(lease => {order.push('writer'); return lease;});
  const reading = lock.read().then(lease => {order.push('reader'); return lease;});
  controller.abort(reason); await rejected; assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  held.release(); const writer = await timeout(writing); assert.deepEqual(order, ['writer']);
  writer.release(); const reader = await timeout(reading); assert.deepEqual(order, ['writer', 'reader']);
  reader.release(); assert.ok(lock.isIdle());
});

test('canceling a delivered guard does not release its holder or admit a competing writer', async () => {
  for (const write of [false, true]) {
    const lock = new AsyncRwLock(), controller = new AbortController();
    const held = await (write ? lock.write(controller.signal) : lock.read(controller.signal));
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    let entered = false; const next = lock.write().then(lease => {entered = true; return lease;});
    controller.abort(); await Promise.resolve(); assert.equal(entered, false); assert.equal(lock.isIdle(), false);
    held.release(); const writer = await timeout(next); writer.release(); assert.ok(lock.isIdle());
  }
});

test('legacy preview rejects the actual held host owner and succeeds after its release', async t => {
  const {catalog, key} = await fixture(t, script(READ_REQUEST + SUCCESS + '\n' + SHUTDOWN));
  const service = new OriginalNativePreviewService(catalog), held = await service.lockHostForTest();
  try {await assert.rejects(service.preview(key, '/synthetic/busy'), cause => cause instanceof NativeHostError && cause.code === 'plugin_host_busy');}
  finally {held.release();}
  assert.equal(service.hostForTest, null);
  try {const value = await timeout(service.preview(key, '/synthetic/accepted')); assert.equal(value.fileCount, 1n);}
  finally {await timeout(service.shutdown());}
});

test('canceling a queued project preview does not dispatch or block the next manual preview', async t => {
  const {catalog, key} = await fixture(t, script(READ_REQUEST + SUCCESS + '\n' + SHUTDOWN));
  const service = new OriginalNativePreviewService(catalog), held = await service.lockHostForTest();
  const controller = new AbortController(), reason = new Error('queued caller canceled');
  try {
    const pending = service.projectPreview(key, '/synthetic/not-dispatched', controller.signal);
    const rejected = assert.rejects(pending, cause => cause === reason); controller.abort(reason); await timeout(rejected);
    assert.equal(service.hostForTest, null); assert.equal(service.cleanupFenceForTest.value, false);
  } finally {held.release();}
  try {assert.equal((await timeout(service.preview(key, '/synthetic/next'))).fileCount, 1n);}
  finally {await timeout(service.shutdown());}
});

test('canceled shutdown loses its queued writer position while the transferred project lease remains owned', async t => {
  const {catalog, key} = await fixture(t, script('exit 0'));
  const service = new OriginalNativePreviewService(catalog), lease = await service.projectOperation(key);
  const controller = new AbortController(), reason = new Error('shutdown observer canceled');
  try {
    const pending = service.shutdown(controller.signal), rejected = assert.rejects(pending, cause => cause === reason);
    controller.abort(reason); await timeout(rejected); assert.equal(service.cleanupFenceForTest.value, false);
    assert.equal(service.hostForTest, null);
  } finally {lease[Symbol.dispose]();}
  await timeout(service.shutdown());
  await assert.rejects(service.projectOperation(key), cause => cause instanceof NativeHostError && cause.code === 'plugin_host_stopping');
});

test('pre-canceled service operations do not stop the owner or create a staging session', async t => {
  const {catalog, key} = await fixture(t, script('exit 0'));
  const service = new OriginalNativePreviewService(catalog), reason = new Error('not started'), signal = AbortSignal.abort(reason);
  for (const pending of [service.preview(key, '/synthetic/none', signal), service.projectPreview(key, '/synthetic/none', signal), service.projectOperation(key, signal), service.shutdown(signal)]) {
    await assert.rejects(pending, cause => cause === reason);
  }
  assert.equal(service.hostForTest, null); assert.equal(service.cleanupFenceForTest.value, false);
  await catalog.nativeStaging.run(async slot => {assert.equal(slot.session, null);});
  const lease = await service.projectOperation(key); lease[Symbol.dispose](); await service.shutdown();
});

test('a late canceled staging operation releases its real directories and session after catalog disposal', async t => {
  const {catalog, key} = await fixture(t, script('exit 0')), resource = catalog.resource.bind(catalog);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.mock.method(catalog, 'resource', async (packageKey: string, relative: string) => {
    const value = await resource(packageKey, relative);
    if (relative === 'host') {entered.resolve(); await release.promise;}
    return value;
  });
  const service = new OriginalNativePreviewService(catalog), controller = new AbortController(), reason = new Error('staging observer canceled');
  const pending = service.preview(key, '/synthetic/never-spawned', controller.signal);
  pending.catch(() => undefined);
  try {
    await timeout(entered.promise); controller.abort(reason);
    await assert.rejects(pending, cause => cause === reason); assert.equal(service.hostForTest, null);
    release.resolve();
    const session = await timeout((async () => {
      for (;;) {
        const found = await catalog.nativeStaging.run(async slot => slot.session?.path() ?? null);
        if (found !== null) return found;
        await sleep(5);
      }
    })());
    await catalog[Symbol.asyncDispose]();
    await timeout((async () => {
      for (;;) {
        try {await access(session);}
        catch (cause) {assert.ok(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT'); return;}
        await sleep(5);
      }
    })());
    assert.equal(service.cleanupFenceForTest.value, false);
  } finally {release.resolve();}
});
