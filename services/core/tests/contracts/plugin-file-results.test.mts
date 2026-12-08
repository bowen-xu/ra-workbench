import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {RequestFileLease} from '../../src/plugin-data/file-results/lease.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import type {PluginDataPolicy} from '../../src/storage/plugin-data-policy.mts';
import {fileFixture} from './plugin-file-results-fixture.mts';

test('real package streams >16MiB raw input and output with exact values while its shared backend survives', async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const text = 'x'.repeat(9 * 1024 * 1024);
  await f.insert('a', ' '.repeat(16 * 1024 * 1024 + 1) + '{"exact":9007199254740993,"zero":-0.0,"text":"中\\u0000😀"}');
  await f.insert('b', JSON.stringify({text})); await f.insert('c', JSON.stringify({text}));
  const result = await f.run({}, {deadlineMs: 30_000}); assert.ok(Array.isArray(result) && result.length === 3);
  const first = result[0]; assert.ok(isJsonObject(first)); assert.equal(first.exact, 9007199254740993n); assert.ok(Object.is(first.zero, -0));
  assert.equal(first.text, '中\0😀'); assert.equal(f.slot.fileLease, undefined);
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid); assert.equal(after.pings, 2); assert.equal(after.files, 1);
});

for (const phase of ['begin', 'policy'] as const) test(`${phase} failure before dispatch leaves the same healthy shared backend untouched`, async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const guard = await f.app.store.connection(), db = guard.raw; await guard.close();
  assert.ok(db instanceof WorkerConnection);
  const controlled = new Error(`controlled ${phase} failure`);
  const exec = db.exec.bind(db), policy = db.pluginPolicy?.bind(db); assert.ok(policy);
  const failing = phase === 'begin' ? t.mock.method(db, 'exec', async (sql: string) => {if (sql === 'begin deferred') throw controlled; await exec(sql);})
    : t.mock.method(db, 'pluginPolicy', async (value: PluginDataPolicy | null) => {if (value !== null) throw controlled; await policy(value);});
  try {await assert.rejects(f.run(), error => error instanceof PluginDataError && error.cause === controlled);}
  finally {failing.mock.restore();}
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid); assert.equal(after.files, 0); assert.equal(f.slot.fileLease, undefined);
});

test('committed cleanup failure preserves committed outcome and retains owner while SQL is already available', async t => {
  const f = await fileFixture(t); await f.insert('a', '{"value":1}');
  const original = RequestFileLease.prototype.close; let fail = true;
  const failing = t.mock.method(RequestFileLease.prototype, 'close', async function(this: RequestFileLease) {
    if (fail) throw new Error('controlled cleanup failure'); await original.call(this);
  });
  try {
    await assert.rejects(f.run(), error => error instanceof PluginDataError && error.outcome === 'committed' && error.code === 'plugin_file_cleanup_unconfirmed');
    assert.ok(f.slot.fileLease); const guard = await f.app.store.connection(); await guard.close();
  } finally {fail = false; failing.mock.restore(); await f.slot.fileLease?.close(); f.slot.fileLease = undefined;}
});

test('domain failure plus cleanup failure retains original declared diagnostic and rolledBack outcome', async t => {
  const f = await fileFixture(t), original = RequestFileLease.prototype.close; let fail = true;
  const failing = t.mock.method(RequestFileLease.prototype, 'close', async function(this: RequestFileLease) {
    if (fail) throw new Error('controlled cleanup failure'); await original.call(this);
  });
  try {
    await assert.rejects(f.run({mode: 'fail'}), error => error instanceof PluginDeclaredError && error.code === 'sample_refused'
      && error.outcome === 'rolledBack' && error.details.cleanupUnconfirmed === true && error.cause instanceof AggregateError);
  } finally {fail = false; failing.mock.restore(); await f.slot.fileLease?.close(); f.slot.fileLease = undefined;}
});

test('commit finishing after the budget reports committed timeout without killing the completed backend', async t => {
  const f = await fileFixture(t), before = await f.ping(); assert.ok(isJsonObject(before));
  const guard = await f.app.store.connection(), db = guard.raw; await guard.close(); const exec = db.exec.bind(db);
  const slow = t.mock.method(db, 'exec', async (sql: string) => {await exec(sql); if (sql === 'commit') await delay(650);});
  try {await assert.rejects(f.run({}, {deadlineMs: 500}), error => error instanceof PluginDataError && error.code === 'plugin_backend_timeout' && error.outcome === 'committed');}
  finally {slow.mock.restore();}
  const after = await f.ping(); assert.ok(isJsonObject(after)); assert.equal(after.pid, before.pid);
});
