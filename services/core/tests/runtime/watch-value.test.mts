import assert from 'node:assert/strict';
import {test} from 'node:test';
import {WatchValue} from '../../src/runtime/watch-value.mts';

test('replacement retains the previous value and receiver disposal stops wakeups', () => {
  const watch = new WatchValue('old'), values: string[] = [];
  const subscription = watch.subscribe(value => {values.push(value);});
  assert.equal(watch.sendReplace('new'), 'old');
  subscription[Symbol.dispose](); watch.sendReplace('last');
  assert.deepEqual(values, ['new']); assert.equal(watch.borrow(), 'last');
});
test('closing the sender wakes retained receivers once and keeps the last value', () => {
  const watch = new WatchValue(17); let closed = 0;
  watch.subscribeClosed(() => {closed++;});
  watch.close(); watch.close();
  assert.equal(closed, 1); assert.equal(watch.isClosed(), true);
  assert.equal(watch.borrow(), 17); assert.throws(() => watch.sendReplace(18), /closed/u);
});
test('a receiver created after sender closure observes closure without a cleanup race', async () => {
  const watch = new WatchValue(false); watch.close(); let wakes = 0;
  watch.subscribeClosed(() => {wakes++;});
  const canceled = watch.subscribeClosed(() => {wakes += 10;}); canceled[Symbol.dispose]();
  assert.equal(wakes, 0); await Promise.resolve(); assert.equal(wakes, 1);
});
