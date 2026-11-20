// Six original workspace/execution/tests.rs tests. Real process ownership and Drop cancellation.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {performance} from 'node:perf_hooks';
import {ProcessError, type ProcessSpec, type ProcessLimits} from '../../../../src/agent/process.mts';
import {MARKER} from '../../../../src/agent/workspace/execution.mts';
import {Fixture, fs, path, sleep, randomUUID, manifest, error, exists} from './lease-fixture.mts';
async function setup(temp: Fixture) {const store = await temp.store(), m = manifest(); m.identity.environment_id = 'test'; m.files = []; return temp.own(await store.create(m, []));}
function spec(directory: string, script: string): ProcessSpec {return {program: '/bin/sh', arguments: ['-c', script], directory, environment: new Map()};}
function limits(): ProcessLimits {return {retainedBytes: 1024, executionTimeout: 5000, drainTimeout: 2000};}
test('hook_pipe_cancellation_reaps_before_releasing_writer_intent', async () => {
  await using temp = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution()), [process, input] = await guard.spawnHook(spec(guard.workingDirectory(), 'exec /bin/sleep 30'), limits()); input.close(); await assert.rejects(lease.changes(), error('Busy'));
  const outcome = await process.finish(Promise.resolve()); assert.equal(outcome.reason, 'cancelled'); assert.ok(outcome.drained && outcome.exit !== null && outcome.resourceError === null); assert.deepEqual(await lease.changes(), []);
});
test('dropped_hook_supervisor_preserves_intent_without_claiming_quiescence', async () => {
  await using temp = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution()), [process, input] = await guard.spawnHook(spec(guard.workingDirectory(), 'exec /bin/sleep 30'), limits()); input[Symbol.dispose]();
  // Dispose the actual transport and retained descriptors without clearing the execution marker.
  await process[Symbol.asyncDispose](); await assert.rejects(lease.changes(), error('Busy'));
});
test('drop_cancels_and_clears_intent_only_after_supervised_reaping', async () => {
  await using temp = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution()), session = await guard.spawn(spec(guard.workingDirectory(), 'exec /bin/sleep 30'), limits(), null); await assert.rejects(lease.changes(), error('Busy')); session[Symbol.dispose]();
  const deadline = performance.now() + 4000; for (;;) {try {assert.deepEqual(await lease.changes(), []); break;} catch (cause) {if (!error('Busy')(cause)) throw cause; assert.ok(performance.now() < deadline, 'supervised reaping timeout'); await sleep(5);}}
});
test('changed_marker_is_preserved_and_release_error_does_not_hide_exit', async () => {
  await using temp = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution()), work = guard.workingDirectory(), session = await guard.spawn(spec(work, 'read line; exit 7'), limits(), null), marker = path.join(path.dirname(work), MARKER);
  await fs.rename(marker, marker.replace(/\.[^.]*$/u, '.old')); await fs.writeFile(marker, 'replacement'); await session.write(Buffer.from('\n')); const result = await session.finish();
  assert.ok(result.drained); assert.equal(result.exit?.code, 7); assert.equal(result.error, null); assert.ok(result.resourceError instanceof ProcessError && result.resourceError.kind === 'ResourceRelease'); assert.deepEqual(await fs.readFile(marker), Buffer.from('replacement')); await assert.rejects(lease.changes(), error('Busy'));
});
test('mismatched_cwd_never_launches_and_leaves_intent_for_recovery', async () => {
  await using temp = await Fixture.new(); await using outside = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution());
  await assert.rejects(guard.spawn(spec(outside.root, 'touch launched'), limits(), null), cause => cause instanceof ProcessError && cause.kind === 'Invalid'); assert.equal(await exists(outside.join('launched')), false); await assert.rejects(lease.changes(), error('Busy'));
});
test('bound_terminal_releases_intent_and_preserves_terminal_output', async () => {
  await using temp = await Fixture.new(); const lease = await setup(temp), guard = temp.own(await lease.beginExecution()), session = await guard.spawn(spec(guard.workingDirectory(), '/bin/stty size'), limits(), {rows: 40, columns: 120}); const result = await session.finish();
  assert.ok(result.drained && result.resourceError === null); assert.ok(result.terminal !== null); assert.ok(Buffer.from(result.terminal.head).toString('utf8').includes('40 120')); assert.deepEqual(await lease.changes(), []);
});
