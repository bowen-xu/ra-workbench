import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {executeCoreCommand} from '../../src/app/command-execution.mts';
import {encodeCoreCommandResult} from '../../src/app/command-results.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {commandExecutors} from '../../src/app/commands/execution.mts';
import {commandArgumentCodecs} from '../../src/app/commands/arguments.mts';
import {originalCommandBindings} from '../../src/app/command-bindings.mts';
import {UnknownCommandError} from '../../src/app/command-arguments.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle, ApplicationHandleError} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {BootstrapResources} from '../../src/app/bootstrap-resources.mts';
import {sources} from '../../src/app/core-sources.mts';
import {ApplicationUpdate} from '../../src/application-update.mts';
import {CommandError, ResearchProjectSerde} from '../../src/project.mts';
import {NoteDocumentSnapshotSerde} from '../../src/notes/model.mts';
import {closeWindow, subscribe, type WaitResourceTable, type HistoryWaitWebview} from '../../src/agent/history-wait-commands.mts';

const bytes = (value: string): Uint8Array => Buffer.from(value);
class TestResourceTable implements WaitResourceTable {
  private next = 1; private readonly values = new Map<number, object>();
  entries() {return this.values.entries();}
  add(value: object) {const id = this.next++; this.values.set(id, value); return id;}
  get(id: number) {return this.values.get(id);}
  take(id: number) {const value = this.values.get(id); this.values.delete(id); return value;}
}
function context(application: NodeApplicationHandle, webview: HistoryWaitWebview = {resources: new TestResourceTable(), windowResources: new TestResourceTable()}): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PHYSICAL_PORT');};
  return {application, webview, attachments: {revealItemsInDirectory: unavailable},
    updates: {check: unavailable, emit: unavailable, restart: unavailable}, dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable}, noteExport: {assetResolver: unavailable},
    compile: {agentCompileSynctex: unavailable}, confirmQuit: unavailable};
}
function application(root = resolve('.tmp/stages-3/command-execution/synthetic')): NodeApplicationHandle {
  return new NodeApplicationHandle({identifier: 'com.bowenxu.research-assistant', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: false,
    paths: {data: join(root, 'data'), configuration: join(root, 'configuration'), cache: join(root, 'cache'), home: root,
      resources: join(root, 'resources'), development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
}
async function isolated(t: TestContext): Promise<string> {
  const parent = resolve('.tmp/stages-3/command-execution'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'app-')); t.after(() => rm(root, {recursive: true, force: true})); return root;
}

test('execution covers the 396 retained commands in source order', () => {
  assert.equal(Object.keys(commandExecutors).length, 396);
  assert.deepEqual(Object.keys(commandExecutors), Object.keys(commandArgumentCodecs));
});

test('invalid arguments and unavailable platform commands fail before any owner access', async () => {
  const app = application(), base = context(app);
  let accessed = false;
  const guarded: CommandContext = {...base, get application(): never {accessed = true; throw new Error('unexpected owner access');}};
  await assert.rejects(executeCoreCommand(guarded, 'structured_get_resource_version', bytes('{}')));
  const unix = originalCommandBindings.find(binding => binding.guard === 'unix'); assert.ok(unix);
  await assert.rejects(executeCoreCommand(guarded, unix.name, bytes('{}'), 'win32'), UnknownCommandError);
  await assert.rejects(executeCoreCommand(guarded, 'toString', bytes('{}')), UnknownCommandError);
  assert.equal(accessed, false);
});

test('managed lookup uses the same application owner and retains the original missing-state error', async () => {
  const app = application(), ctx = context(app);
  await assert.rejects(executeCoreCommand(ctx, 'application_update_status', bytes('{}')), error =>
    error instanceof ApplicationHandleError && error.code === 'APP_STATE_MISSING' && error.owner === 'ApplicationUpdate');
  const update = new ApplicationUpdate(); app.manage('ApplicationUpdate', update);
  assert.deepEqual(await executeCoreCommand(ctx, 'application_update_status', bytes('{"state":"fake"}')), update.status());
  assert.equal(app.state('ApplicationUpdate'), update);
});

test('updater AppHandle and implicit update state bind to the original shared instance', async () => {
  const app = application(), update = new ApplicationUpdate(), events: unknown[] = [];
  app.manage('ApplicationUpdate', update);
  const ctx: CommandContext = {...context(app), updates: {async check(timeout) {assert.equal(timeout, 30_000); return {ok: true, value: null};},
    emit(name, status) {events.push({name, status});}, restart(): never {throw new Error('unexpected restart');}}};
  const result = await executeCoreCommand(ctx, 'application_update_check', bytes('{}'));
  assert.deepEqual(result, update.status()); assert.ok(events.length > 0);
  assert.equal(update.status().phase, 'upToDate');
});

test('history resources belong to the invoking webview and window, not renderer-supplied tables', async () => {
  const app = application(), window = new TestResourceTable();
  const first = context(app, {resources: new TestResourceTable(), windowResources: window});
  const sibling = context(app, {resources: new TestResourceTable(), windowResources: window});
  const other = context(app);
  const firstId = await executeCoreCommand(first, 'agent_create_history_wait', bytes('{"webview":"fake"}'));
  const siblingId = await executeCoreCommand(sibling, 'agent_create_history_wait', bytes('{}'));
  const otherId = await executeCoreCommand(other, 'agent_create_history_wait', bytes('{}'));
  assert.equal(typeof firstId, 'number'); assert.equal(typeof siblingId, 'number'); assert.equal(typeof otherId, 'number');
  if (typeof firstId !== 'number' || typeof siblingId !== 'number' || typeof otherId !== 'number') throw new Error('resource ID required');
  const firstWait = subscribe(first.webview.resources, firstId), siblingWait = subscribe(sibling.webview.resources, siblingId), otherWait = subscribe(other.webview.resources, otherId);
  assert.ok(firstWait && siblingWait && otherWait);
  await executeCoreCommand(first, 'agent_cancel_history_wait', bytes(`{"resourceId":${firstId}}`));
  assert.equal(firstWait.lifetime.aborted, true); assert.equal(siblingWait.lifetime.aborted, false); assert.equal(otherWait.lifetime.aborted, false);
  closeWindow(window);
  assert.equal(siblingWait.lifetime.aborted, true); assert.equal(otherWait.lifetime.aborted, false);
});

test('fixed dictionary assets use the original whitelist and primitive failure values', async () => {
  const requested: string[] = [];
  const ctx: CommandContext = {...context(application()), dictionary: {get(path) {requested.push(path); return {bytes: bytes('{"schemaVersion":1}')};}}};
  assert.equal(await executeCoreCommand(ctx, 'read_dictionary_asset', bytes('{"name":"manifest.json"}')), '{"schemaVersion":1}');
  await assert.rejects(executeCoreCommand(ctx, 'read_dictionary_asset', bytes('{"name":"../../credentials"}')), cause => cause === '无效的词库资源名称');
  assert.deepEqual(requested, ['dictionary/ecdict-v2/manifest.json']);
});

test('confirmed quit delegates to the same host gate and retains failed-quit identity for retry', async () => {
  const failure = new Error('original quit failure'); let attempts = 0;
  const ctx: CommandContext = {...context(application()), async confirmQuit() {if (++attempts === 1) throw failure;}};
  await assert.rejects(executeCoreCommand(ctx, 'confirm_app_quit', bytes('{}')), error => error === failure);
  assert.equal(await executeCoreCommand(ctx, 'confirm_app_quit', bytes('{}')), undefined);
  assert.equal(attempts, 2);
});

test('dispatch distinguishes invalid arguments, missing owners, declared errors and unexpected failures', async () => {
  const base = context(application()); let accessed = false;
  const guarded: CommandContext = {...base, get application(): never {accessed = true; throw new Error('unexpected access');}};
  const invalid = await dispatchCoreCommand(guarded, 'request-1', 'structured_get_resource_version', bytes('{'));
  assert.equal(accessed, false);
  assert.equal(invalid.requestId, 'request-1'); assert.equal(invalid.command, 'structured_get_resource_version');
  assert.equal(invalid.ok, false);
  if (invalid.ok || invalid.error.kind !== 'runtime') throw new Error('runtime argument failure required');
  assert.equal(invalid.error.failure.code, 'CORE_COMMAND_ARGUMENTS_INVALID');
  assert.equal(invalid.error.failure.phase, 'arguments'); assert.ok(invalid.error.failure.diagnostic);
  const missing = await dispatchCoreCommand(base, 'request-2', 'application_update_status', bytes('{}'));
  assert.equal(missing.ok, false);
  if (missing.ok || missing.error.kind !== 'runtime') throw new Error('missing owner failure required');
  assert.equal(missing.error.failure.code, 'APP_STATE_MISSING');
  const declared = await dispatchCoreCommand(base, 'request-3', 'read_dictionary_asset', bytes('{"name":"../private"}'));
  if (declared.ok || declared.error.kind !== 'declared') throw new Error('declared original error required');
  assert.equal(Buffer.from(declared.error.bytes).toString(), '"无效的词库资源名称"');
  const unexpected = await dispatchCoreCommand({...base, async confirmQuit() {throw Object.assign(new Error('PRIVATE_SENTINEL'), {code: 'EIO'});}}, 'request-4', 'confirm_app_quit', bytes('{}'));
  if (unexpected.ok || unexpected.error.kind !== 'runtime') throw new Error('unexpected failure required');
  assert.deepEqual(unexpected, {requestId: 'request-4', command: 'confirm_app_quit', ok: false, error: {kind: 'runtime', failure: {
    code: 'CORE_COMMAND_UNDECLARED_FAILURE', message: 'Core command returned an undeclared failure', phase: 'execute', causeCode: 'EIO',
  }}});
});

test('decoded requests execute original project/note SQL and survive store close/reopen', async t => {
  const root = await isolated(t), app = application(root); let projectId: string; let pageId: string;
  {
    await using resources = new BootstrapResources(); const store = await resources.openStore(app, sources()); app.manage('AppStore', store);
    const ctx = context(app);
    const rejected = await dispatchCoreCommand(ctx, 'sql-invalid', 'create_project', bytes('{"draft":{"title":" ","summary":""}}'));
    if (rejected.ok || rejected.error.kind !== 'declared') throw new Error('original project error required');
    assert.equal(Buffer.from(rejected.error.bytes).toString(), '{"code":"invalid_project","message":"项目名称不能为空"}');
    const accepted = await dispatchCoreCommand(ctx, 'sql-create', 'create_project', bytes('{"draft":{"title":"Dispatched project","summary":""}}'));
    if (!accepted.ok || accepted.result.kind !== 'json') throw new Error('encoded project result required');
    assert.equal(ResearchProjectSerde.decode(accepted.result.bytes).title, 'Dispatched project');
    const created = ResearchProjectSerde.decode(ResearchProjectSerde.encode(await commandExecutors.create_project(ctx, bytes('{"draft":{"title":"  Migrated project  ","summary":"synthetic"},"store":"fake"}'))));
    projectId = created.id; assert.equal(created.title, 'Migrated project'); assert.equal(created.literatureCount, 0n);
    const listed = await commandExecutors.list_projects(ctx, bytes('{}')); assert.equal(listed.some(value => value.id === projectId), true);
    assert.deepEqual(encodeCoreCommandResult('list_projects', listed).bytes,
      new Uint8Array(Buffer.from('[' + listed.map(value => Buffer.from(ResearchProjectSerde.encode(value)).toString()).join(',') + ']')));
    await assert.rejects(commandExecutors.create_project(ctx, bytes('{"draft":{"title":" ","summary":""}}')), cause => cause instanceof CommandError && cause.code === 'invalid_project');
    const page = await commandExecutors.create_note_page(ctx, bytes('{"draft":{"title":"Migrated note"}}'));
    pageId = page.page.id; assert.equal(page.page.title, 'Migrated note');
    const snapshot = await commandExecutors.load_note_document(ctx, bytes(`{"pageId":"${pageId}"}`));
    assert.deepEqual(encodeCoreCommandResult('load_note_document', snapshot).bytes, new Uint8Array(NoteDocumentSnapshotSerde.encode(snapshot)));
    assert.deepEqual(NoteDocumentSnapshotSerde.decode(NoteDocumentSnapshotSerde.encode(snapshot)), page);
  }
  const reopenedApp = application(root);
  await using reopened = new BootstrapResources(); const store = await reopened.openStore(reopenedApp, sources()); reopenedApp.manage('AppStore', store);
  const ctx = context(reopenedApp), projects = await commandExecutors.list_projects(ctx, bytes('{}'));
  assert.equal(projects.some(value => value.id === projectId), true);
  assert.equal((await commandExecutors.load_note_document(ctx, bytes(`{"pageId":"${pageId}"}`))).page.title, 'Migrated note');
});
