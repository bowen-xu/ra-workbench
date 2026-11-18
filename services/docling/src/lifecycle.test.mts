import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Lifecycle} from './lifecycle.mts';

test('u64 idle budgets do not round down at the JavaScript integer boundary', () => {
  let now = 0;
  const lifecycle = new Lifecycle(9007199254740993n, undefined, () => now);
  assert.equal(lifecycle.tick(), false);
  now = 9007199254740992;
  assert.equal(lifecycle.tick(), false);
  now = 9007199254740994;
  assert.equal(lifecycle.tick(), true);
});

test('shutdown cancellation drains accepted work before idle exit', () => {
  const lifecycle = new Lifecycle(0n), lease = lifecycle.grant('synthetic-client');
  const active = lifecycle.admit('synthetic-request', lease);
  lifecycle.control.requestStop();
  assert.equal(lifecycle.tick(), false);
  assert.equal(active.task.controller.signal.aborted, true);
  active.release();
  assert.equal(lifecycle.tick(), true);
});
