import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServiceControl, statusLabel } from './control.mts';
import { ConversionTasks } from './conversion-tasks.mts';

test('stopping is idempotent and cannot be overwritten by late status', async () => {
  const control = new ServiceControl(); assert.ok(statusLabel(control.status()).includes('加载模型'));
  control.update({ ready: true, stopping: false, clients: 0, requests: 2 }); assert.ok(statusLabel(control.status()).includes('2 个任务'));
  const id = control.requestStop(); assert.equal(control.requestStop(), id);
  control.update({ ready: true, stopping: false, clients: 0, requests: 0 }); assert.equal(control.status().stopping, true); await control.stopped();
});
test('cancellation is owned and wins over late admission', () => {
  const tasks = new ConversionTasks(), id = 'fixture-id'; tasks.owned(id, 'lease-a', true);
  assert.throws(() => tasks.register(id, 'lease-a'), { status: 410 }); assert.throws(() => tasks.owned(id, 'lease-b', true));
  const other = tasks.register('other', 'lease-b'); other.pages(2, 10); other.pages(1, 10); assert.equal(other.snapshot().completedPages, 2); assert.equal(other.controller.signal.aborted, false);
});
