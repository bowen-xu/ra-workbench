import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {DesktopDevelopmentSupervisor} from './desktop-development-supervisor.mts';

function fixture() {
  let sequence = 0, failed = false;
  const discarded: number[] = [], reports: unknown[] = [], launched: number[] = [];
  const applications = new Map<number, {exit: ReturnType<typeof Promise.withResolvers<number>>; requested: ReturnType<typeof Promise.withResolvers<void>>; quits: number; failQuit: boolean}>();
  const supervisor = new DesktopDevelopmentSupervisor<number>({
    async build() {if (failed) {failed = false; throw new Error('synthetic compile error');} return ++sequence;},
    async launch(generation) {
      launched.push(generation); const application = {exit: Promise.withResolvers<number>(), requested: Promise.withResolvers<void>(), quits: 0, failQuit: false}; applications.set(generation, application);
      return {exited: application.exit.promise, async requestQuit() {application.quits++; application.requested.resolve(); if (application.failQuit) throw new Error('synthetic quit transport error');}};
    },
    async discard(generation) {discarded.push(generation);}, report: cause => reports.push(cause),
  });
  return {supervisor, applications, discarded, reports, launched, failBuild() {failed = true;}};
}
async function close(f: ReturnType<typeof fixture>, generation: number): Promise<void> {
  const done = f.supervisor.close(); f.applications.get(generation)?.exit.resolve(0); await done;
}

test('failed compilation keeps the current application and never requests its exit', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle();
  f.failBuild(); f.supervisor.rebuild(); await f.supervisor.idle();
  assert.deepEqual(f.launched, [1]); assert.equal(f.applications.get(1)?.quits, 0); assert.equal(f.reports.length, 1);
  await close(f, 1);
});

test('replacement waits for actual exit after a quit request and keeps its running generation', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle(); const first = f.applications.get(1); assert.ok(first);
  f.supervisor.rebuild(); await first.requested.promise; await setImmediate();
  assert.deepEqual(f.launched, [1]); assert.deepEqual(f.discarded, []);
  first.exit.resolve(0); await f.supervisor.idle();
  assert.deepEqual(f.launched, [1, 2]); assert.deepEqual(f.discarded, [1]); await close(f, 2);
});

test('edits arriving while the save gate is blocked supersede the waiting candidate', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle(); const first = f.applications.get(1); assert.ok(first);
  f.supervisor.rebuild(); await first.requested.promise; f.supervisor.rebuild(); first.exit.resolve(0); await f.supervisor.idle();
  assert.deepEqual(f.launched, [1, 3]); assert.ok(f.discarded.includes(2)); await close(f, 3);
});

test('failed quit retains the original owner and a later edit retries without a force kill', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle(); const first = f.applications.get(1); assert.ok(first); first.failQuit = true;
  f.supervisor.rebuild(); await f.supervisor.idle(); assert.deepEqual(f.launched, [1]); assert.equal(f.reports.length, 1);
  first.failQuit = false; f.supervisor.rebuild(); await setImmediate(); first.exit.resolve(0); await f.supervisor.idle();
  assert.deepEqual(f.launched, [1, 3]); assert.equal(first.quits, 2); await close(f, 3);
});

test('abnormal previous exit is reported and does not launch the prepared replacement', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle(); const first = f.applications.get(1); assert.ok(first);
  f.supervisor.rebuild(); await first.requested.promise; first.exit.resolve(7); await f.supervisor.idle();
  assert.deepEqual(f.launched, [1]); assert.match(String(f.reports[0]), /DESKTOP_DEV_PREVIOUS_EXIT_FAILED: 7/u); await f.supervisor.close();
});

test('shutdown during an in-flight build prevents a late application launch', async () => {
  const gate = Promise.withResolvers<number>(), discarded: number[] = [], launched: number[] = [];
  const supervisor = new DesktopDevelopmentSupervisor({build: () => gate.promise,
    async launch(generation: number) {launched.push(generation); return {exited: Promise.resolve(0), async requestQuit() {}};},
    async discard(generation: number) {discarded.push(generation);}, report(cause) {throw cause;}});
  supervisor.rebuild(); const closed = supervisor.close(); gate.resolve(1); await closed;
  assert.deepEqual(launched, []); assert.deepEqual(discarded, [1]);
});
test('a failed manual shutdown can retry the same application without force', async () => {
  const f = fixture(); f.supervisor.rebuild(); await f.supervisor.idle();
  const first = f.applications.get(1); assert.ok(first); first.failQuit = true;
  await assert.rejects(f.supervisor.close(), /synthetic quit transport error/u);
  assert.deepEqual(f.launched, [1]); assert.deepEqual(f.discarded, []);
  first.failQuit = false; await close(f, 1); assert.equal(first.quits, 2);
  assert.deepEqual(f.discarded, [1]);
});
