import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AsyncMutex, AsyncRwLock, type Lease} from '../../src/storage/synchronization.mts';

test('await using releases the actual read guard when the original operation throws', async () => {
  const lock = new AsyncRwLock(); let pending!: Promise<Lease<void>>, admitted = false;
  await assert.rejects(async () => {
    await using guard = await lock.read();
    pending = lock.write().then(value => {admitted = true; return value;});
    await Promise.resolve(); assert.equal(admitted, false);
    throw new Error('original operation failed');
  }, /original operation failed/u);
  using writer = await pending; assert.equal(admitted, true);
});

test('manual release and disposal share one idempotent owner and preserve writer fairness', async () => {
  const lock = new AsyncRwLock(), first = await lock.read(), second = await lock.read();
  const order: string[] = [];
  const writer = lock.write().then(guard => {order.push('writer'); return guard;});
  const reader = lock.read().then(guard => {order.push('reader'); return guard;});
  first.release(); first[Symbol.dispose](); await Promise.resolve(); assert.deepEqual(order, []);
  second[Symbol.dispose](); const writing = await writer; assert.deepEqual(order, ['writer']);
  writing.release(); writing[Symbol.dispose](); using reading = await reader;
  assert.deepEqual(order, ['writer', 'reader']);
});

test('mutex scoped disposal releases the same value and queued owner after failure', async () => {
  const value = {identity: 'same-store'}, mutex = new AsyncMutex(value); let pending!: Promise<Lease<typeof value>>;
  await assert.rejects(async () => {
    await using guard = await mutex.acquire(); assert.equal(guard.value, value);
    pending = mutex.acquire(); throw new Error('original callback failed');
  }, /original callback failed/u);
  using next = await pending; assert.equal(next.value, value);
});
