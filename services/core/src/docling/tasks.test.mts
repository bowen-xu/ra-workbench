import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ParseTasks } from './tasks.mts';

test('finished handles are evicted before blocking new tasks', () => {
  const tasks = new ParseTasks();
  const handles = [];
  for (let index = 0; index < 128; index += 1) {
    const task = tasks.add(); task.result = { runId: 'run' }; handles.push(task.control.id);
  }
  const fresh = tasks.add();
  assert.equal(tasks.get(fresh.control.id), fresh);
  assert.equal(handles.filter(id => { try { tasks.get(id); return true; } catch { return false; } }).length, 127);
});
test('capacity does not evict an active task', () => {
  const tasks = new ParseTasks(); const first = tasks.add();
  for (let index = 1; index < 128; index += 1) tasks.add();
  assert.throws(() => tasks.add());
  assert.equal(tasks.get(first.control.id), first);
});
