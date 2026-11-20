// Integration harness over the production Core/process/main adapters, with an
// isolated synthetic profile. It never adds business commands or starts models.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {app, BrowserWindow, Menu, net} from 'electron';
import {decodeInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {ElectronCoreMainHost} from './electron-core-host.js';
import {ElectronCoreProcess} from './electron-core-process.js';

export async function verifyCoreBootstrap(applicationRoot: string): Promise<void> {
  const directory = app.getPath('userData'), output = process.env.RA_MIGRATION_OUTPUT;
  if (output === undefined) throw new Error('CORE_VERIFICATION_OUTPUT_REQUIRED');
  const initialization = decodeInitialization(JSON.parse(await readFile(path.join(directory, 'core-initialization.json'), 'utf8')));
  console.info('CORE_MIGRATION_CHECKPOINT: paths-loaded');
  await app.whenReady();
  console.info('CORE_MIGRATION_CHECKPOINT: app-ready');
  const window = new BrowserWindow({show: false, webPreferences: {contextIsolation: true, sandbox: true, nodeIntegration: false}});
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  const quitRequested = Promise.withResolvers<void>(), reports: string[] = [], events: string[] = [];
  const host = new ElectronCoreMainHost(window, path.join(applicationRoot, 'renderer'), (name, bytes) => {
    events.push(name);
    if (name === 'app-quit-request') {assert.equal(new TextDecoder().decode(bytes), 'null'); quitRequested.resolve();}
  }, message => reports.push(message));
  const core = new ElectronCoreProcess(path.join(applicationRoot, 'services/core/lib/src/app/electron-entry.mjs'), initialization, host);
  host.attach(core);
  console.info('CORE_MIGRATION_CHECKPOINT: core-spawned');
  const ready = await core.ready;
  console.info('CORE_MIGRATION_CHECKPOINT: core-ready');
  assert.notEqual(ready.processId, process.pid); assert.equal(ready.commandNames.length, 528);
  assert.ok(ready.commandNames.includes('confirm_app_quit')); assert.equal(await core.ping(), ready.processId);
  assert.deepEqual([...host.registrations()].sort(), ['clipboard-manager', 'dialog', 'opener', 'process', 'protocol', 'quit-menu', 'termination', 'updater'].sort());
  assert.ok(Menu.getApplicationMenu()?.getMenuItemById('research-assistant-request-quit'));
  const asset = await net.fetch('tauri://localhost/index.html');
  assert.equal(asset.status, 200); assert.equal(asset.headers.get('access-control-allow-origin'), 'tauri://localhost');
  const resourceBytes = (await asset.arrayBuffer()).byteLength; assert.ok(resourceBytes > 0);
  const forbidden = await net.fetch('tauri://localhost/index.html', {method: 'POST'}); assert.equal(forbidden.status, 405);
  const invalidOrigin = await core.resource(new Request('tauri://other/index.html')); assert.equal(invalidOrigin.status, 403);
  await assert.rejects(core.resource(new Request('tauri://localhost/%2F..%2Foutside')),
    (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'CORE_ASSET_PATH_DENIED' && 'requestId' in cause);
  assert.equal(await core.ping(), ready.processId);
  console.info('CORE_MIGRATION_CHECKPOINT: resources-verified');
  let exited = false; void core.exited.then(() => {exited = true;});
  app.quit(); await quitRequested.promise;
  console.info('CORE_MIGRATION_CHECKPOINT: quit-deferred');
  assert.equal(exited, false); assert.equal(window.isDestroyed(), false); assert.equal(await core.ping(), ready.processId);
  const shown = new Promise<void>(resolve => window.once('show', () => resolve()));
  await core.reopen(false); await shown; assert.equal(window.isVisible(), true); window.hide();
  const exitCode = await core.confirmQuit(); assert.equal(exitCode, 0); assert.equal(exited, true);
  console.info('CORE_MIGRATION_CHECKPOINT: core-stopped');
  assert.equal(reports.length, 0); host.dispose();
  const fixture = new ElectronCoreProcess(path.join(applicationRoot, 'tests/fixtures/core-quit-failure.js'), initialization,
    {execute() {throw new Error('CORE_FIXTURE_HOST_CALL_UNEXPECTED');}, event() {throw new Error('CORE_FIXTURE_EVENT_UNEXPECTED');}, report(message) {reports.push(message);}});
  const fixtureReady = await fixture.ready;
  console.info('CORE_MIGRATION_CHECKPOINT: fixture-ready');
  await assert.rejects(fixture.confirmQuit(), (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'DATA_SHUTDOWN_WORKER'
    && cause.message === 'DATA_SHUTDOWN_WORKER: synthetic retained database' && 'requestId' in cause && typeof cause.requestId === 'string');
  assert.equal(await fixture.ping(), fixtureReady.processId);
  const retried = fixture.confirmQuit(); assert.equal(fixture.confirmQuit(), retried); assert.equal(await retried, 0);
  assert.equal(reports.length, 0);
  const crash = new ElectronCoreProcess(path.join(applicationRoot, 'tests/fixtures/core-quit-failure.js'), {...initialization, version: 'transport-crash'},
    {execute() {throw new Error('CORE_FIXTURE_HOST_CALL_UNEXPECTED');}, event() {throw new Error('CORE_FIXTURE_EVENT_UNEXPECTED');}, report(message) {reports.push(message);}});
  await crash.ready;
  await assert.rejects(crash.ping(), (cause: unknown) => cause instanceof Error && cause.message === 'CORE_PROCESS_EXITED: 17'
    && 'code' in cause && cause.code === 'CORE_PROCESS_EXITED' && 'requestId' in cause && typeof cause.requestId === 'string');
  assert.equal(await crash.exited, 17); assert.equal(reports.length, 0);
  await writeFile(output, JSON.stringify({status: 'passed', processId: process.pid, coreProcessId: ready.processId,
    commands: ready.commandNames.length, resourceBytes, events, registrations: ['process', 'dialog', 'clipboard-manager', 'opener', 'updater', 'protocol', 'termination', 'quit-menu'],
    nativeQuitDeferred: true, restoredWindow: true, failedQuitRetainedAndRetried: true, unexpectedExitRetainsRequest: true, exitCode}, null, 2) + '\n');
  app.exit(0);
}
