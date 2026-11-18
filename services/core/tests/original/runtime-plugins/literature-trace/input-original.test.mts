/** All three original Unix literature_trace/input/tests.rs cases. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {SnapshotInputSerde, snapshotHandle, type Request, type SnapshotInput} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {InputLease, InputCleanup} from '../../../../src/runtime-plugins/literature-trace/input.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {v4} from '../../../../src/runtime/uuid.mts';
import {TempDir, exists} from '../native/package-original-fixture.mts';

function request(): Request {return {protocolVersion: 2, pluginId: 'literature_library', packageKey: 'a'.repeat(64), instanceId: '8cbfd428-3ac1-4bce-b4f6-d41f31063d8e', requestId: v4(), body: {kind: 'initialize'}};}
const unix = {skip: process.platform === 'win32'};
test('lease_writes_complete_readonly_input_with_real_digest_and_drops_only_its_file', unix, async t => {
  const directory = await TempDir.create(t), request_ = request(), input: SnapshotInput = {query: ' raw\t问题\0 ', row: null}, cleanup = new InputCleanup();
  const [lease, reference] = InputLease.stage(directory.path, request_, input, cleanup);
  assert.equal(reference.relativeHandle, snapshotHandle(request_.requestId)); assert.equal(reference.packageKey, request_.packageKey); assert.equal(reference.instanceId, request_.instanceId); assert.equal(reference.requestId, request_.requestId);
  const file = path.join(directory.path, reference.relativeHandle), bytes = await fs.readFile(file);
  assert.equal(reference.byteSize, BigInt(bytes.length)); assert.equal(reference.sha256, createHash('sha256').update(bytes).digest('hex')); assert.deepEqual(SnapshotInputSerde.decode(bytes), input); assert.equal((await fs.stat(file)).mode & 0o777, 0o400);
  await fs.writeFile(path.join(directory.path, 'unrelated'), Buffer.from('preserve')); await lease[Symbol.asyncDispose]();
  assert.equal(await exists(file), false); assert.equal(await exists(path.join(directory.path, 'unrelated')), true); assert.equal(cleanup.failure(), null);
});
test('failed_create_new_never_removes_existing_input_or_exposes_its_path', unix, async t => {
  const directory = await TempDir.create(t), request_ = request(), file = path.join(directory.path, snapshotHandle(request_.requestId));
  await fs.writeFile(file, Buffer.from('PRIVATE_ORIGINAL')); let error: NativeHostError;
  try {InputLease.stage(directory.path, request_, {query: 'PRIVATE_QUERY', row: null}, new InputCleanup()); assert.fail('collision accepted');} catch (cause) {assert.ok(cause instanceof NativeHostError); error = cause;}
  assert.equal(error.code, 'plugin_host_snapshot_stage_failed'); assert.equal(error.pluginId, 'literature_library'); const serialized = JSON.stringify(error); assert.equal(serialized.includes('PRIVATE_'), false); assert.equal(serialized.includes(directory.path), false); assert.deepEqual(await fs.readFile(file), Buffer.from('PRIVATE_ORIGINAL'));
});
test('unlink_failure_latches_safely_even_when_later_cleanup_can_remove_the_file', unix, async t => {
  const directory = await TempDir.create(t), request_ = request(), cleanup = new InputCleanup(), [lease, reference] = InputLease.stage(directory.path, request_, {query: 'q', row: null}, cleanup);
  await fs.chmod(directory.path, 0o500); let result: unknown;
  try {lease.clear();} catch (cause) {result = cause;} finally {await fs.chmod(directory.path, 0o700);}
  assert.ok(result instanceof Error); assert.equal(result.message, 'PermissionDenied'); const cause = cleanup.failure(); assert.ok(cause); assert.equal(cause.includes('PermissionDenied'), true); assert.equal(cause.includes(directory.path), false);
  lease.clear(); assert.equal(await exists(path.join(directory.path, reference.relativeHandle)), false); assert.notEqual(cleanup.failure(), null);
});
