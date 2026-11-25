// Integration harness over the production Core/process/main adapters, with an
// isolated synthetic profile. It never adds business commands or starts models.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {app, BrowserWindow, Menu, net, protocol} from 'electron';
import {pathToFileURL} from 'node:url';
import {decodeInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {ElectronCoreMainHost} from './electron-core-host.js';
import {ElectronCoreProcess} from './electron-core-process.js';
import {ElectronRendererBridge} from './renderer-bridge.js';

export async function verifyCoreBootstrap(applicationRoot: string): Promise<void> {
  const directory = app.getPath('userData'), output = process.env.RA_MIGRATION_OUTPUT;
  if (output === undefined) throw new Error('CORE_VERIFICATION_OUTPUT_REQUIRED');
  const initialization = decodeInitialization(JSON.parse(await readFile(path.join(directory, 'core-initialization.json'), 'utf8')));
  console.info('CORE_MIGRATION_CHECKPOINT: paths-loaded');
  await app.whenReady();
  console.info('CORE_MIGRATION_CHECKPOINT: app-ready');
  const rendererRoot = path.join(applicationRoot, 'renderer');
  protocol.handle('ra-workbench', request => {
    const url = new URL(request.url), relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const resolved = path.resolve(rendererRoot, relative);
    if (url.hostname !== 'app' || !resolved.startsWith(rendererRoot + path.sep)) return new Response('DESKTOP_RESOURCE_DENIED', {status: 403});
    return net.fetch(pathToFileURL(resolved).href);
  });
  const window = new BrowserWindow({show: false, webPreferences: {preload: path.join(applicationRoot, 'apps/desktop/src/preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false}});
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  const quitRequested = Promise.withResolvers<void>(), reports: string[] = [], events: string[] = [];
  let renderer: ElectronRendererBridge | undefined;
  const host = new ElectronCoreMainHost(window, path.join(applicationRoot, 'renderer'), (name, bytes) => {
    renderer?.publish(name, bytes);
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
  const asset = await net.fetch('ra-workbench-core://localhost/index.html');
  assert.equal(asset.status, 200); assert.equal(asset.headers.get('access-control-allow-origin'), 'ra-workbench-core://localhost');
  const resourceBytes = (await asset.arrayBuffer()).byteLength; assert.ok(resourceBytes > 0);
  const forbidden = await net.fetch('ra-workbench-core://localhost/index.html', {method: 'POST'}); assert.equal(forbidden.status, 405);
  const invalidOrigin = await core.resource(new Request('ra-workbench-core://other/index.html')); assert.equal(invalidOrigin.status, 403);
  await assert.rejects(core.resource(new Request('ra-workbench-core://localhost/%2F..%2Foutside')),
    (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'CORE_ASSET_PATH_DENIED' && 'requestId' in cause);
  assert.equal(await core.ping(), ready.processId);
  console.info('CORE_MIGRATION_CHECKPOINT: resources-verified');
  let exited = false; void core.exited.then(() => {exited = true;});
  app.quit(); await quitRequested.promise;
  console.info('CORE_MIGRATION_CHECKPOINT: quit-deferred');
  assert.equal(exited, false); assert.equal(window.isDestroyed(), false); assert.equal(await core.ping(), ready.processId);
  // On macOS, app.quit() is cancelled by the before-quit guard. Electron then
  // makes a hidden window visible again without emitting a second `show`
  // event, so observe the actual visibility state instead of relying on that
  // one-shot event.
  const shown = new Promise<void>((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const poll = () => {
      if (window.isVisible()) {resolve(); return;}
      if (performance.now() >= deadline) {reject(new Error('CORE_REOPEN_WINDOW_TIMEOUT')); return;}
      setTimeout(poll, 25);
    };
    poll();
  });
  console.info('CORE_MIGRATION_CHECKPOINT: reopen-requested visible=' + window.isVisible());
  await core.reopen(false); await shown; assert.equal(window.isVisible(), true); window.hide();
  console.info('CORE_MIGRATION_CHECKPOINT: reopen-verified');
  renderer = new ElectronRendererBridge(window, core);
  const scopes: string[] = [], openWebview = core.openWebview.bind(core);
  core.openWebview = async () => {const id = await openWebview(); scopes.push(id); return id;};
  await window.loadURL('ra-workbench://app/index.html');
  const preload: unknown = await window.webContents.executeJavaScript(`(async () => {
    const bridge = window.researchAssistantDesktop;
    if (bridge.protocolVersion !== 2) throw new Error('PRELOAD_PROTOCOL_INVALID');
    const mountedBy = performance.now() + 15000;
    while (!document.querySelector('.app-shell') && performance.now() < mountedBy) await new Promise(resolve => setTimeout(resolve, 20));
    if (!document.querySelector('.app-shell')) throw new Error('MIGRATED_WORKBENCH_NOT_MOUNTED');
    const reply = await bridge.invoke('create_project', JSON.stringify({draft: {title: 'Renderer transported project', summary: 'synthetic'}}));
    if (!reply.ok || JSON.parse(reply.result.json).title !== 'Renderer transported project') throw new Error('PRELOAD_PROJECT_FAILED');
    const failure = await bridge.invoke('create_project', JSON.stringify({draft: {title: '', summary: ''}}));
    if (failure.ok || failure.error.kind !== 'declared' || JSON.parse(failure.error.json).code !== 'invalid_project') throw new Error('PRELOAD_FAILURE_LOST');
    const unknown = await bridge.invoke('toString', '{}');
    if (unknown.ok || unknown.error.failure.code !== 'CORE_COMMAND_UNKNOWN') throw new Error('PRELOAD_COMMAND_GUARD_FAILED');
    await bridge.window.hide(); if (await bridge.window.isVisible()) throw new Error('PRELOAD_WINDOW_VISIBLE');
    await bridge.window.setZoom(1.2); await bridge.window.setZoom(1);
    try {await bridge.window.setZoom(7); throw new Error('PRELOAD_ZOOM_ACCEPTED');} catch (error) {if (!error || error.code !== 'DESKTOP_ZOOM_INVALID' || typeof error.requestId !== 'string') throw error;}
    window.bridgeEvents = [];
    window.stopBridgeEvents = await bridge.listen('synthetic-event', event => window.bridgeEvents.push(event));
    return {nodeGlobalsAbsent: typeof require === 'undefined' && typeof process === 'undefined', productionTreeMounted: true, methods: Object.keys(bridge).sort(), requestId: reply.requestId};
  })()`);
  assert.ok(preload !== null && typeof preload === 'object' && 'nodeGlobalsAbsent' in preload && preload.nodeGlobalsAbsent === true);
  assert.ok('methods' in preload); assert.deepEqual(preload.methods, ['fileDrop', 'invoke', 'listen', 'platform', 'protocolVersion', 'window']);
  renderer.publish('synthetic-event', new TextEncoder().encode('{"exact":9007199254740993}'));
  const eventsReceived: unknown = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const check = () => {if (window.bridgeEvents.length) resolve(window.bridgeEvents); else if (performance.now() > deadline) reject(new Error('PRELOAD_EVENT_TIMEOUT')); else setTimeout(check, 10);}; check();
  })`);
  assert.deepEqual(eventsReceived, [{event: 'synthetic-event', json: '{"exact":9007199254740993}'}]);
  await window.webContents.executeJavaScript(`window.stopBridgeEvents(); window.researchAssistantDesktop.window.isVisible()`);
  renderer.publish('synthetic-event', new TextEncoder().encode('null'));
  assert.equal(await window.webContents.executeJavaScript('window.bridgeEvents.length'), 1);
  const previousScope = scopes[0]; assert.ok(previousScope);
  const loaded = new Promise<void>(resolve => window.webContents.once('did-finish-load', () => resolve()));
  window.webContents.reload(); await loaded; await core.ping();
  await assert.rejects(core.invoke(previousScope, 'list_projects', new TextEncoder().encode('{}')), (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'CORE_WEBVIEW_UNAVAILABLE');
  assert.equal(await window.webContents.executeJavaScript(`window.researchAssistantDesktop.invoke('list_projects', '{}').then(reply => reply.ok)`), true);
  assert.equal(scopes.length, 2); assert.notEqual(scopes[0], scopes[1]);
  const denied = new BrowserWindow({show: false, webPreferences: {preload: path.join(applicationRoot, 'apps/desktop/src/preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false}});
  await denied.loadURL('ra-workbench://app/index.html');
  assert.equal(await denied.webContents.executeJavaScript(`window.researchAssistantDesktop.invoke('create_project', '{}').then(() => false, error => String(error).includes('DESKTOP_IPC_DENIED'))`), true);
  assert.equal(await denied.webContents.executeJavaScript(`window.researchAssistantDesktop.platform.paths.downloads().then(() => false, error => String(error).includes('DESKTOP_IPC_DENIED'))`), true);
  denied.destroy();
  console.info('CORE_MIGRATION_CHECKPOINT: preload-verified');
  const first = await core.openWebview(), sibling = await core.openWebview();
  const invoke = (command: string, input = '{}', webview = first) => core.invoke(webview, command, new TextEncoder().encode(input));
  const rejected = await invoke('create_project', '{"draft":{"title":" ","summary":""}}');
  if (rejected.ok || rejected.error.kind !== 'declared') throw new Error('CORE_EXPECTED_PROJECT_REJECTION');
  assert.equal(new TextDecoder().decode(rejected.error.bytes), '{"code":"invalid_project","message":"项目名称不能为空"}');
  const project = await invoke('create_project', '{"draft":{"title":"Electron transported project","summary":"synthetic"}}');
  if (!project.ok || project.result.kind !== 'json') throw new Error('CORE_EXPECTED_PROJECT_RESULT');
  const projectJson: unknown = JSON.parse(new TextDecoder().decode(project.result.bytes));
  assert.ok(projectJson !== null && typeof projectJson === 'object' && 'title' in projectJson && projectJson.title === 'Electron transported project');
  assert.match(new TextDecoder().decode(project.result.bytes), /"literatureCount":0,/u);
  const invalidArguments = await invoke('create_project', '{');
  if (invalidArguments.ok || invalidArguments.error.kind !== 'runtime') throw new Error('CORE_EXPECTED_ARGUMENT_REJECTION');
  assert.equal(invalidArguments.error.failure.code, 'CORE_COMMAND_ARGUMENTS_INVALID');
  const unknown = await invoke('toString');
  if (unknown.ok || unknown.error.kind !== 'runtime') throw new Error('CORE_EXPECTED_UNKNOWN_COMMAND');
  assert.equal(unknown.error.failure.code, 'CORE_COMMAND_UNKNOWN');
  const missingDictionary = await invoke('read_dictionary_asset', '{"name":"../outside"}');
  if (missingDictionary.ok || missingDictionary.error.kind !== 'declared') throw new Error('CORE_EXPECTED_DICTIONARY_REJECTION');
  assert.equal(new TextDecoder().decode(missingDictionary.error.bytes), '"无效的词库资源名称"');
  const font = await host.execute({name: 'resolve-asset', path: '/resources/note-pdf-fonts/KaTeX_Main-Regular.ttf', https: false});
  assert.ok(font !== null && typeof font === 'object' && 'bytes' in font && font.bytes instanceof Uint8Array && font.bytes.byteLength > 0);
  assert.equal(await host.execute({name: 'downloads-directory'}), app.getPath('downloads'));
  const resource = await invoke('agent_create_history_wait');
  if (!resource.ok) throw new Error('CORE_EXPECTED_WAIT_RESOURCE');
  const resourceId: unknown = JSON.parse(new TextDecoder().decode(resource.result.bytes)); assert.equal(typeof resourceId, 'number');
  const conversation: unknown = JSON.parse(await readFile(path.join(directory, 'core-test-conversation.json'), 'utf8'));
  assert.ok(conversation !== null && typeof conversation === 'object' && 'conversationId' in conversation && typeof conversation.conversationId === 'string');
  // The original long poll requires the observed durable watermark. Without
  // reading history first it correctly returns an immediate resync request.
  const history = await invoke('agent_read_history', JSON.stringify({request: {conversationId: conversation.conversationId, afterSeq: 0, limit: 1, snapshotId: null}}));
  assert.ok(history.ok);
  const historyValue: unknown = JSON.parse(new TextDecoder().decode(history.result.bytes));
  assert.ok(historyValue !== null && typeof historyValue === 'object' && 'watermark' in historyValue && typeof historyValue.watermark === 'number');
  const wait = invoke('agent_wait_for_history_cancellable', JSON.stringify({resourceId, request: {conversationId: conversation.conversationId, afterSeq: historyValue.watermark, waitMs: 30000}}));
  // Both requests await readiness. The ordered ping confirms the wait reached
  // Core before closing the frame; a close before admission is a different case.
  await core.ping();
  core.closeWebview(first);
  const cancelled = await wait;
  if (cancelled.ok || cancelled.error.kind !== 'declared') throw new Error('CORE_EXPECTED_HISTORY_CANCELLATION');
  assert.equal(new TextDecoder().decode(cancelled.error.bytes), '"cancelled"');
  await assert.rejects(invoke('list_projects'), (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'CORE_WEBVIEW_UNAVAILABLE' && 'requestId' in cause);
  const listed = await invoke('list_projects', '{}', sibling); assert.ok(listed.ok);
  const updater = await invoke('application_update_check', '{}', sibling);
  if (!updater.ok) throw new Error('CORE_EXPECTED_BOUND_UPDATER');
  const updaterStatus: unknown = JSON.parse(new TextDecoder().decode(updater.result.bytes));
  assert.ok(updaterStatus !== null && typeof updaterStatus === 'object' && 'phase' in updaterStatus && updaterStatus.phase === 'failed');
  console.info('CORE_MIGRATION_CHECKPOINT: commands-verified');
  const quit = await invoke('confirm_app_quit', '{}', sibling);
  assert.ok(quit.ok); assert.equal(new TextDecoder().decode(quit.result.bytes), 'null');
  const exitCode = await core.exited; assert.equal(exitCode, 0); assert.equal(exited, true);
  console.info('CORE_MIGRATION_CHECKPOINT: core-stopped');
  assert.equal(reports.length, 0); renderer.dispose(); host.dispose();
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
    nativeQuitDeferred: true, restoredWindow: true, failedQuitRetainedAndRetried: true, unexpectedExitRetainsRequest: true,
    originalCommandInvocation: true, frameCloseCancelsHistory: true, preloadInvocation: true, preloadEvents: true,
    unauthorizedWindowDenied: true, navigationReplacesResourceScope: true, migratedProductionTreeMounted: true,
    updaterPhysicalAdapterConnected: true, updaterFeedUnavailableIsBoundFailure: true, exitCode}, null, 2) + '\n');
  app.exit(0);
}
