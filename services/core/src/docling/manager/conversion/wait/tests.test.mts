import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DoclingCommandError, DoclingError } from '../../../error.mts';
import { ParseControl } from '../../../task-control.mts';
import { forResponse } from '../wait.mts';
import type { WaitClock } from '../wait.mts';

class Clock implements WaitClock {
  time = 0; sequence = 0; readonly timers = new Map<number, { due: number; callback: () => void }>();
  now(): number { return this.time; }
  setTimer(callback: () => void, ms: number): number { const id = this.sequence++; this.timers.set(id, { due: this.time + ms, callback }); return id; }
  clearTimer(timer: unknown): void { this.timers.delete(timer as number); }
  sleep(ms: number): Promise<void> { return new Promise(resolve => this.setTimer(resolve, ms)); }
  async flush(): Promise<void> { for (let index = 0; index < 12; index++) await Promise.resolve(); }
  async advance(ms: number): Promise<void> {
    const target = this.time + ms; await this.flush();
    for (;;) {
      const next = [...this.timers].sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!next || next[1].due > target) break;
      this.time = next[1].due; this.timers.delete(next[0]); next[1].callback(); await this.flush();
    }
    this.time = target; await this.flush();
  }
}
const progress = () => ({ stage: 'parsing', completedPages: 2n, totalPages: 16n });
const pending = <Value,>(): Promise<Value> => new Promise(() => {});
test('unchanged page responses keep a long conversion alive', async () => {
  const clock = new Clock(), control = new ParseControl();
  const work = forResponse(clock.sleep(35_000).then(() => ({ status: 'success' })), async () => progress(), async () => {}, control, 10_000n, clock);
  await clock.advance(35_000); assert.deepEqual(await work, { status: 'success' }); assert.equal(clock.now(), 35_000); assert.equal(control.snapshot().completedPages, 2n);
});
test('loading_models stage keeps conversion alive without timing out', async () => {
  const clock = new Clock(), control = new ParseControl();
  const work = forResponse(
    clock.sleep(25_000).then(() => ({ status: 'success' })),
    async () => ({ stage: 'loading_models', completedPages: 0n, totalPages: 0n }),
    async () => {},
    control,
    10_000n,
    clock,
  );
  await clock.advance(25_000);
  assert.deepEqual(await work, { status: 'success' });
  assert.equal(control.snapshot().stage, 'loading_models');
});
test('failed polls time out since last valid response with diagnostics', async () => {
  const clock = new Clock(), control = new ParseControl(); let calls = 0;
  const work = forResponse(pending(), async () => { if (++calls <= 2) return progress(); throw new DoclingError('Request', 'Docling status HTTP 503'); }, async () => {}, control, 10_000n, clock);
  const result = work.catch(cause => cause); await clock.advance(10_300); const error = await result;
  assert.ok(error instanceof DoclingError); assert.equal(clock.now(), 10_300); const command = new DoclingCommandError(error); assert.equal(command.code, 'response_timeout');
  for (const expected of ['连续 10000 毫秒', '有效任务状态响应', control.id, 'HTTP 503']) assert.ok(command.message.includes(expected));
});
test('invalid status does not extend deadline', async () => {
  for (const invalid of [{ ...progress(), stage: 'unknown' }, { ...progress(), completedPages: 17n }]) {
    const clock = new Clock(); const work = assert.rejects(forResponse(pending(), async () => invalid, async () => {}, new ParseControl(), 10_000n, clock), { kind: 'ResponseTimeout' });
    await clock.advance(10_000); await work; assert.equal(clock.now(), 10_000);
  }
});
test('stuck poll cannot block deadline', async () => {
  const clock = new Clock(); const work = assert.rejects(forResponse(pending(), pending, async () => {}, new ParseControl(), 10_000n, clock), { kind: 'ResponseTimeout' });
  await clock.advance(10_000); await work;
});
test('stuck poll cannot block completed conversion', async () => {
  const clock = new Clock(); const work = forResponse(clock.sleep(1000).then(() => ({ status: 'success' })), pending, async () => {}, new ParseControl(), 10_000n, clock);
  await clock.advance(1000); assert.deepEqual(await work, { status: 'success' });
});
test('cancellation interrupts polling but waits for conversion confirmation', async () => {
  const clock = new Clock(), control = new ParseControl(); control.cancel(); let release: (() => void) | undefined, calls = 0;
  const request = new Promise<void>(resolve => { release = resolve; }).then(() => clock.sleep(1000)).then(() => { throw new DoclingError('Cancelled'); });
  const work = assert.rejects(forResponse(request, pending, async () => { assert.equal(++calls, 1); release?.(); }, control, 10_000n, clock), { kind: 'Cancelled' });
  await clock.advance(1000); await work; assert.equal(clock.now(), 1000);
});
