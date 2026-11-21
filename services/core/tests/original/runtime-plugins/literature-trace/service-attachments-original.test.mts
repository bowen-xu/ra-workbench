import {originalSql, type Authorization} from "../../sqlite-hooks.mts";
/** Original three service attachment lifecycle tests, all closures and original 8-second waits retained. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture, PDF} from './service-attachments-original-fixture.mts';
import {failure} from '../native/package-original-fixture.mts';
import {timeout, WAIT} from './service-original-fixture.mts';
import type {ServiceLifecyclePlatform, SqlReadContext} from './service-lifecycle-original-contract.mts';
// Real worker/channel/Arc adapter remains a physical gate. No fixture action/result dispatcher.
import {platform} from './save-original-platform-node.mts';
const tasks: ServiceLifecyclePlatform = platform;
test('pdf_bytes_position_and_index_reads_complete_while_host_is_busy', async t => {
  const f = await fixture(t), host = await f.service.hostMutex.acquire();
  try {const [bytes, state, indexed] = await timeout(Promise.all([f.service.attachments(f.store.clone(), f.key, f.read()), f.service.attachments(f.store.clone(), f.key, {kind: 'getState', itemId: 'paper', attachmentId: f.attachmentId}), f.service.attachments(f.store.clone(), f.key, {kind: 'isIndexed', attachmentId: f.attachmentId})]));
    assert.ok(bytes.kind === 'bytes'); assert.deepEqual(bytes.value, PDF); assert.deepEqual(state, {kind: 'state', value: null}); assert.deepEqual(indexed, {kind: 'indexed', value: false}); assert.equal(f.service.host, null);
  } finally {host.release();}
});
test('readonly_attachment_rejects_changed_sql_before_execution', async t => {
  const f = await fixture(t), file = path.join(f.package_.path, 'writing/data/attachment-content-path.v1.sql'); await fs.writeFile(file, Buffer.concat([await fs.readFile(file), Buffer.from(' ')]));
  const error = await failure(() => f.service.attachments(f.store.clone(), f.key, f.read())); assert.equal(error.code, 'runtime_plugin_resource_changed'); assert.equal(error.packageKey, f.key); assert.ok(error.instanceId === null && error.requestId === null);
  const host = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {host.release();} await f.service.shutdown();
});
test('cancelled_read_is_drained_before_shutdown_and_new_reads_are_rejected', async t => {
  const f = await fixture(t), [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), timedOut = new Int32Array(new SharedArrayBuffer(4)); let paused = false;
  const guard = await f.store.connection(); try {originalSql(guard.raw).authorizer(async (context: SqlReadContext): Promise<Authorization> => {if (!paused && context.action.kind === "Read" && context.action.tableName === 'attachments') {paused = true; enteredTx.send(undefined); try {await releaseRx.recvTimeout(WAIT);} catch {Atomics.store(timedOut, 0, 1);}} return 'allow';});} finally {await guard.close();}
  const client = tasks.spawn(() => f.service.attachments(f.store.clone(), f.key, f.read()));
  try {await tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise;} catch {releaseTx.send(undefined); assert.fail('read did not reach SQL barrier');}
  client.abort(); let cancelled = false; try {await client.promise;} catch (cause) {cancelled = tasks.isCancelled(cause);}
  let ended = false; const shutdown = f.service.shutdown().finally(() => {ended = true;}); await Promise.resolve(); const waiting = !ended;
  const rejected = failure(() => timeout(f.service.attachments(f.store.clone(), f.key, f.read()))); let released = false; try {releaseTx.send(undefined); released = true;} catch { /* Original send().is_ok() is asserted after drain. */ }
  const drained = await timeout(shutdown).then(() => ({ok: true} as const), (error: unknown) => ({ok: false, error} as const)); assert.ok(cancelled && waiting); assert.ok(released && Atomics.load(timedOut, 0) === 0); if (!drained.ok) throw drained.error;
  const reset = await f.store.connection(); try {originalSql(reset.raw).authorizer(null);} finally {await reset.close();}
  const error = await rejected; assert.equal(error.code, 'plugin_host_stopping'); assert.equal(error.packageKey, f.key);
});
