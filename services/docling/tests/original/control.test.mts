/** Complete original control.rs inline test, including its 100ms deadline. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ServiceControl, statusLabel} from '../../src/control.mts';
import {timeout} from './deadline.mts';

test('stopping_is_idempotent_and_cannot_be_overwritten_by_a_late_status', async () => {
  const control = new ServiceControl();
  assert.ok(statusLabel(control.status()).includes('加载模型'));
  control.update({ready: true, requests: 2, stopping: false, clients: 0});
  assert.ok(statusLabel(control.status()).includes('2 个任务'));
  const id = control.requestStop();
  assert.equal(control.requestStop(), id);
  control.update({ready: true, requests: 0, stopping: false, clients: 0});
  assert.equal(control.stopping(), true);
  await timeout(100, control.stopped());
});
