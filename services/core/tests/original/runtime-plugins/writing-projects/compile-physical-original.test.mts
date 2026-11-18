/** Original compile/cache.rs, process.rs and tools.rs tests. Original Unix cfg and process/timer ownership retained. */
import test from 'node:test'; import assert from 'node:assert/strict'; import {Readable} from 'node:stream'; import {setTimeout as delay} from 'node:timers/promises';
import {cleanupWithLimits, directorySize} from '../../../../src/runtime-plugins/writing-projects/compile/cache.mts';
import {run, runWithTimeouts, readLimited} from '../../../../src/runtime-plugins/writing-projects/compile/process.mts';
import {compilePathFor} from '../../../../src/runtime-plugins/writing-projects/compile/tools.mts';
import {directory, fs, join, exists} from './foundation-original-fixture.mts';
const MAX_STREAM_BYTES = 2 * 1024 * 1024;
test('retains_protected_runs_while_enforcing_count_and_size', async t => {
  const root = await directory(t, 'writing-cache'); for (let index = 0; index < 10; index++) {const run = join(root, `run-${String(index).padStart(2, '0')}`); await fs.mkdir(run, {recursive: true}); await fs.writeFile(join(run, 'artifact'), new Uint8Array(4));}
  const protectedRuns = new Set(['run-00', 'run-01']); await cleanupWithLimits(root, protectedRuns, 4, 12n, 60_000); const remaining = new Set(await fs.readdir(root)); assert.ok(remaining.has('run-00')); assert.ok(remaining.has('run-01')); assert.ok(remaining.size <= 4); assert.ok(await directorySize(root) <= 16n); await fs.rm(root, {recursive: true});
});
test('removes_symlinks_without_following_them', {skip: process.platform === 'win32'}, async t => {
  const root = await directory(t, 'writing-cache'), outside = await directory(t, 'writing-cache-outside'); await fs.writeFile(join(outside, 'keep'), 'safe'); await fs.symlink(outside, join(root, 'unsafe-link'));
  await cleanupWithLimits(root, new Set(), 4, 1024n, 60_000); assert.equal(await exists(join(root, 'unsafe-link')), false); assert.equal(await fs.readFile(join(outside, 'keep'), 'utf8'), 'safe'); await fs.rm(root, {recursive: true}); await fs.rm(outside, {recursive: true});
});
test('output_limit_marks_only_excess_and_drains_the_reader', async () => {
  for (const size of [MAX_STREAM_BYTES - 1, MAX_STREAM_BYTES, MAX_STREAM_BYTES + 1]) {const bytes = Buffer.alloc(size, 'x'); let position = 0; const reader = Readable.from((function* () {while (position < bytes.length) {const start = position; position = Math.min(bytes.length, position + 16 * 1024); yield bytes.subarray(start, position);}})());
    const output = await readLimited(reader, {value: 0n}), expected = 'x'.repeat(Math.min(size, MAX_STREAM_BYTES)); assert.equal(output, size > MAX_STREAM_BYTES ? `${expected}\n[output truncated at 2 MiB]\n` : expected); assert.equal(BigInt(position), BigInt(size));
  }
});
test('captures_completed_process_output', async () => {const outcome = await run({executable: '/bin/sh', args: ['-c', "printf 'compile output'"]}, {load: () => false}, 2000n); assert.equal(outcome.state, 'completed'); assert.ok(outcome.status.success()); assert.equal(outcome.stdout, 'compile output');});
test('stops_processes_after_the_total_timeout', {skip: process.platform === 'win32'}, async () => {const outcome = await runWithTimeouts({executable: '/bin/sleep', args: ['30']}, {load: () => false}, 80n, 2000n); assert.equal(outcome.state, 'timedOut');});
test('stops_processes_that_stop_producing_output', {skip: process.platform === 'win32'}, async () => {const outcome = await runWithTimeouts({executable: '/bin/sh', args: ['-c', 'printf started; exec /bin/sleep 30']}, {load: () => false}, 2000n, 80n); assert.equal(outcome.state, 'timedOut'); assert.equal(outcome.stdout, 'started');});
test('truncates_process_output_and_drains_both_pipes', {skip: process.platform === 'win32'}, async () => {
  const outcome = await runWithTimeouts({executable: '/bin/sh', args: ['-c', 'dd if=/dev/zero bs=65536 count=33 2>/dev/null; dd if=/dev/zero bs=65536 count=33 >&2 2>/dev/null']}, {load: () => false}, 30_000n, 30_000n); assert.equal(outcome.state, 'completed'); assert.ok(outcome.status.success()); for (const output of [outcome.stdout, outcome.stderr]) {assert.equal(Buffer.byteLength(output), MAX_STREAM_BYTES + Buffer.byteLength('\n[output truncated at 2 MiB]\n')); assert.ok(output.endsWith('\n[output truncated at 2 MiB]\n'));}
});
test('honours_cancellation_before_waiting_for_process', {skip: process.platform === 'win32'}, async () => {const outcome = await run({executable: '/bin/sh', args: ['-c', 'exec /bin/sleep 30']}, {load: () => true}, 2000n); assert.equal(outcome.state, 'cancelled');});
test('cancellation_terminates_descendant_processes', {skip: process.platform === 'win32'}, async t => {
  const root = await directory(t, 'writing-process'), marker = join(root, 'descendant-finished'); let cancelled = false;
  const trigger = (async () => {await delay(80); cancelled = true;})();
  const outcome = await run({executable: '/bin/sh', args: ['-c', '(sleep 0.4; printf leaked > "$1") & wait', 'writing-process-test', marker]}, {load: () => cancelled}, 2000n); await trigger; await delay(500); assert.equal(outcome.state, 'cancelled'); assert.equal(await exists(marker), false, 'descendant survived process-group cancellation'); await fs.rm(root, {recursive: true});
});
test('compile_path_has_no_duplicate_directories', () => {const value = compilePathFor('/usr/bin/latexmk'), parts = value.split(':'); assert.equal(new Set(parts).size, parts.length);});
