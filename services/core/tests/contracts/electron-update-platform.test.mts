import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApplicationUpdate, safeReason} from '../../src/application-update.mts';
import {ElectronUpdatePlatform, mapHostUpdateError} from '../../src/app/electron-update-platform.mts';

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

test('Electron updater proxy supports lightweight host-staged receipts, streaming progress, and byte-free install IPC', async () => {
  const operations: unknown[] = [];
  let finishDownload!: () => void;
  const downloadGate = new Promise<void>(resolve => {finishDownload = resolve;});
  const events: unknown[] = [];
  const platform = new ElectronUpdatePlatform(async operation => {
    operations.push(operation);
    if (operation.name === 'application-update-check') return {token: 'staged-token', version: '0.8.4'};
    if (operation.name === 'application-update-download') {
      await downloadGate;
      return {token: operation.token, version: '0.8.4', sizeBytes: 320_000_000, sha256: 'ab'.repeat(32)};
    }
    if (operation.name === 'application-update-install') return {joined: true, result: {ok: true}};
    if (operation.name === 'application-update-restart') return undefined;
    throw new Error('unexpected update operation');
  }, '0.8.3', status => events.push(status));

  const state = new ApplicationUpdate();
  const checked = await state.check(platform);
  assert.equal(checked.phase, 'available');

  const downloading = state.download(platform);
  await new Promise(resolve => setImmediate(resolve));
  platform.reportProgress('staged-token', 100_000_000, 320_000_000);
  platform.reportProgress('staged-token', 220_000_000, 320_000_000);
  finishDownload();
  const downloaded = await downloading;
  assert.equal(downloaded.phase, 'downloaded');
  assert.equal(downloaded.readyToInstall, true);
  assert.equal(downloaded.downloaded, 320_000_000n);
  assert.equal(downloaded.total, 320_000_000n);

  await assert.rejects(state.install(platform), /UPDATE_RESTART_REQUESTED/u);
  const installOp = operations.find(op => typeof op === 'object' && op !== null && 'name' in op && op.name === 'application-update-install') as Record<string, unknown>;
  assert.deepEqual(installOp, {name: 'application-update-install', token: 'staged-token'});
});

test('Electron updater error mapping preserves actionable diagnostics without leaking query secrets', () => {
  assert.equal(safeReason(mapHostUpdateError(Object.assign(new Error('sig bad'), {code: 'MINISIGN_SIGNATURE_INVALID'}))), '更新签名校验失败，未安装');
  assert.equal(safeReason(mapHostUpdateError(Object.assign(new Error('更新包 HTTP 404'), {code: 'UPDATER_ARCHIVE_HTTP'}))), 'HTTP 404');
  assert.match(safeReason(mapHostUpdateError(Object.assign(new Error('permission denied'), {code: 'EACCES'}))), /权限认证失败/u);
  const sanitized = safeReason(mapHostUpdateError(new Error('failed fetching https://updates.example.com/app.dmg?auth=topsecret')));
  assert.ok(sanitized.includes('https://updates.example.com/app.dmg'));
  assert.ok(!sanitized.includes('topsecret'));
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
