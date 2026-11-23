// Original history_wait_commands.rs dropped wait future and service/updates.rs Waiter release.
import assert from 'node:assert/strict';
import test from 'node:test';
import {getEventListeners} from 'node:events';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {NoticeChannel, NoticeError} from '../../src/agent/service-slot.mts';
const timers = () => process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length;
test('an already canceled receiver allocates no wait timer or listener', async () => {
  const channel = new NoticeChannel<string>(2), receiver = channel.subscribe(), controller = new AbortController(), reason = new Error('owner canceled');
  controller.abort(reason); const before = timers();
  await assert.rejects(receiver.recv(performance.now() + 30_000, controller.signal), error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0); assert.equal(timers(), before);
});
test('cancellation removes the actual pending timer/listener and preserves the receiver cursor', async () => {
  const channel = new NoticeChannel<string>(2), receiver = channel.subscribe(), controller = new AbortController(), reason = new Error('window closed'), before = timers();
  const pending = receiver.recv(performance.now() + 30_000, controller.signal);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1); assert.equal(timers(), before + 1);
  controller.abort(reason); await assert.rejects(pending, error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0); assert.equal(timers(), before);
  channel.send('after cancellation'); assert.equal(await receiver.recv(), 'after cancellation');
});
test('canceling one subscription leaves the other actual wait owner active', async () => {
  const channel = new NoticeChannel<string>(2), first = channel.subscribe(), second = channel.subscribe(), canceled = new AbortController(), live = new AbortController();
  const one = first.recv(performance.now() + 30_000, canceled.signal), two = second.recv(performance.now() + 30_000, live.signal);
  canceled.abort(); await assert.rejects(one, error => error === canceled.signal.reason);
  assert.equal(getEventListeners(canceled.signal, 'abort').length, 0); assert.equal(getEventListeners(live.signal, 'abort').length, 1);
  channel.send('accepted'); assert.equal(await two, 'accepted'); assert.equal(getEventListeners(live.signal, 'abort').length, 0);
});
test('the original timeout, lag recovery, and channel close outcomes remain observable', async () => {
  const channel = new NoticeChannel<string>(1), receiver = channel.subscribe();
  assert.equal(await receiver.recv(performance.now()), null);
  channel.send('old'); channel.send('current');
  await assert.rejects(receiver.recv(), error => error instanceof NoticeError && error.kind === 'Lagged' && error.skipped === 1);
  assert.equal(await receiver.recv(), 'current');
  const controller = new AbortController(), pending = receiver.recv(Infinity, controller.signal); await nextTurn(); channel.close();
  await assert.rejects(pending, error => error instanceof NoticeError && error.kind === 'Closed'); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
