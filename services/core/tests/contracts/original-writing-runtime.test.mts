import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {ownFuture} from '../original/runtime-plugins/project-role/workspace-future-original-node.mts';
import {allocationIdentity} from '../original/runtime-plugins/project-role/workspace-string-allocation-original-node.mts';
import {OriginalNativePreviewService} from '../original/runtime-plugins/native/service-original-node.mts';
import {fixture} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {stage} from '../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../src/runtime-plugins/native/transport.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {deadline, waitOwned} from '../../src/runtime-plugins/native/owned-task.mts';

test('a polled original future starts once and reports the actual pending and completed action', async () => {
  const release = Promise.withResolvers<number>(); let starts = 0;
  const future = ownFuture(async () => {starts++; return release.promise;});
  assert.deepEqual(await future.pollOnce(), {kind: 'Pending'}); assert.equal(starts, 1);
  release.resolve(7); assert.equal(await future.join(), 7);
  assert.deepEqual(await future.pollOnce(), {kind: 'Ready', value: 7}); assert.equal(starts, 1);
});

test('a retained original future preserves its rejection for both observation methods', async () => {
  const original = new Error('synthetic future failure'), future = ownFuture(async () => {throw original;});
  await assert.rejects(future.pollOnce(), cause => cause === original);
  await assert.rejects(future.join(), cause => cause === original);
});

test('original UTF8 text allocations retain actual addresses and distinguish equal-value owners and assignments', async () => {
  const current = {text: '原文🙂\0manuscript'}, other = {text: current.text};
  const original = allocationIdentity(current), separate = allocationIdentity(other);
  assert.equal(typeof original, 'bigint'); assert.notEqual(original, separate);
  await setImmediate(); assert.equal(allocationIdentity(current), original);
  const copy = structuredClone(current); assert.equal(copy.text, current.text);
  assert.notEqual(allocationIdentity(copy), original);
  current.text = current.text;
  assert.equal(current.text, '原文🙂\0manuscript'); assert.notEqual(allocationIdentity(current), original);
  assert.equal(allocationIdentity(other), separate);
});

test('original text slots support empty input and reject invalid UTF8 or a non-owned accessor', () => {
  const empty = {text: ''}; assert.equal(typeof allocationIdentity(empty), 'bigint'); assert.equal(empty.text, '');
  empty.text = 'next'; assert.equal(empty.text, 'next');
  assert.throws(() => allocationIdentity({text: '\ud800'}), /ORIGINAL_STRING_UTF8_REQUIRED/);
  let reads = 0;
  const accessor = {get text() {reads++; return 'not a data slot';}, set text(_value: string) {}};
  assert.throws(() => allocationIdentity(accessor), /ORIGINAL_STRING_OWNED_SLOT_REQUIRED/); assert.equal(reads, 0);
});

test('original Native service hooks install and terminate the same real host and drain both pipes', {skip: process.platform === 'win32'}, async t => {
  const script = Buffer.from([
    '#!/bin/sh', 'IFS= read -r line', 'identity=${line%\\"body\\":*}',
    'printf \'%s"body":{"kind":"initialized","capability":"writing.import-preview","version":1}}\\n\' "$identity"',
    'IFS= read -r pending', 'IFS= read -r another', 'exit 0', '',
  ].join('\n'));
  const {root, catalog, key} = await fixture(t, script);
  await chmod(join(root.path, 'writing', 'host'), 0o755);
  const staged = await stage(catalog, key), service = new OriginalNativePreviewService(catalog);
  await using host = NativeHost.spawn(staged, key);
  try {
    await deadline(8000, signal => waitOwned(host.initialize(signal), signal));
    await service.installHostForTest(host);
    assert.equal(await service.terminateActiveHostForTest(), host.instanceId);
    assert.equal(host.process.exit()?.signal, 9);
  } finally {
    try {await service.shutdown();} catch (cause) {assert.ok(cause instanceof NativeHostError);}
  }
});
