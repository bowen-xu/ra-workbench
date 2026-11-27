import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ElectronUpdatePlatform} from '../../src/app/electron-update-platform.mts';

test('Electron updater proxy retains one download future and verified bytes', async () => {
  const calls: string[] = [];
  const platform = new ElectronUpdatePlatform(async operation => {
    calls.push(operation.name);
    if (operation.name === 'application-update-check') return {token: 'synthetic-token', version: '0.9.0'};
    if (operation.name === 'application-update-download') return {token: operation.token, version: '0.9.0', bytes: new Uint8Array([1, 2, 3])};
    throw new Error('unexpected update operation');
  }, '0.8.0', () => undefined);
  const checked = await platform.check(30_000);
  assert.equal(checked.ok, true);
  if (!checked.ok || checked.value === null) throw new Error('update missing');
  const future = checked.value.download(() => undefined, () => undefined);
  const wakes: (() => void)[] = [];
  assert.deepEqual(future.poll(() => wakes.push(() => undefined)), {kind: 'pending'});
  await new Promise(resolve => setImmediate(resolve));
  const ready = future.poll(() => undefined);
  assert.deepEqual(ready, {kind: 'ready', value: {ok: true, value: new Uint8Array([1, 2, 3])}});
  assert.deepEqual(calls, ['application-update-check', 'application-update-download']);
});

test('Electron updater proxy preserves the main-process install outcome', async () => {
  const platform = new ElectronUpdatePlatform(async operation => {
    if (operation.name === 'application-update-check') return {token: 'synthetic-token', version: '0.9.0'};
    if (operation.name === 'application-update-install') return {joined: true, result: {ok: true}};
    throw new Error('unexpected update operation');
  }, '0.8.0', () => undefined);
  const checked = await platform.check(30_000);
  assert.equal(checked.ok, true);
  if (!checked.ok || checked.value === null) throw new Error('update missing');
  assert.deepEqual(await checked.value.install(new Uint8Array([1, 2, 3])), {joined: true, result: {ok: true, value: undefined}});
});

test('Electron updater restart delegates relaunch to the main process', () => {
  const calls: string[] = [];
  const platform = new ElectronUpdatePlatform(async operation => {calls.push(operation.name);}, '0.8.0', () => undefined);
  assert.throws(() => platform.restart(), cause => cause instanceof Error && 'code' in cause && cause.code === 'UPDATE_RESTART_REQUESTED');
  assert.deepEqual(calls, ['application-update-restart']);
});
