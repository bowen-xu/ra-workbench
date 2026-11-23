import assert from 'node:assert/strict';
import {threadId} from 'node:worker_threads';
import test from 'node:test';
import {closeCpuWorkers, CpuWorker, drainCpuWorkers, runCpuTask, type CpuTask} from '../src/cpu-worker.mts';

type Identified = {readonly value: string; readonly threadId: number};
const task = <Input, Output>(exportName: string, input: Input): CpuTask<Input, Output> => ({module: new URL(`./cpu-worker-task${import.meta.url.endsWith('.mjs') ? '.mjs' : '.mts'}`, import.meta.url), exportName, input});

test('runs serializable producers on a distinct worker and preserves queue order', async () => {
  await using worker = new CpuWorker(4);
  const values = await Promise.all([
    worker.run(task<{readonly value: string}, Identified>('identify', {value: 'a'})),
    worker.run(task<{readonly value: string}, Identified>('identify', {value: 'b'})),
  ]);
  assert.deepEqual(values.map(value => value.value), ['a', 'b']);
  assert.ok(values.every(value => value.threadId !== threadId));
});

test('retains started work after cancellation and reports producer failures', async () => {
  await using worker = new CpuWorker(4);
  const controller = new AbortController();
  const pending = worker.run(task<{readonly value: string; readonly milliseconds: number}, Identified>('delayed', {value: 'retained', milliseconds: 20}), controller.signal);
  controller.abort(new DOMException('cancelled observation', 'AbortError'));
  await assert.rejects(pending, error => error instanceof DOMException && error.name === 'AbortError');
  await worker.drain();
  await assert.rejects(worker.run(task<{readonly message: string}, never>('fail', {message: 'synthetic CPU failure'})), error => error instanceof Error && error.message === 'synthetic CPU failure');
});

test('rejects malformed failure envelopes and drains the real worker task', async () => {
  await using worker = new CpuWorker(4);
  await assert.rejects(worker.run(task<{readonly id: number}, string>('malformedFailure', {id: 1})), error =>
    error instanceof Error && error.message === 'CPU worker protocol violation');
  await worker.drain();
});

test('reuses the shared producer and closes it explicitly', async () => {
  const first = await runCpuTask<{readonly value: string}, Identified>(task('identify', {value: 'first'}));
  const second = await runCpuTask<{readonly value: string}, Identified>(task('identify', {value: 'second'}));
  assert.equal(first.threadId, second.threadId);
  await drainCpuWorkers();
  await closeCpuWorkers();
});
