// A package declares the kinds of submission it provides sessions of (plan 4.5, third
// extension point). The kind is the resource kind a conversation binding names. The
// package declares the preamble of the instructions of a session of that kind, and Core
// appends the fragments every host shares. It also declares the read operation that
// confirms the scope of a session of its kind; Core asks it before a submission of that
// kind is restored. The packages below are ones Core has never seen.
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {attachPluginData, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {decodeSubmissionKinds, type PluginSubmissionKind} from '../../src/plugin-data/submission-kinds.mts';
import {SessionKindProviders, SessionKindFailure} from '../../src/agent/session-kinds.mts';
import {hostInstructions, NOTES} from '../../src/agent/host-instructions.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {fixture, json, sdk, writePackage, type Fixture} from './plugin-data-fixture.mts';

const ID = 'sample-kinds', PREAMBLE = 'You are a synthetic assistant for one kind of submission.\n\n';
const OPERATIONS: readonly PluginDataOperation[] = [{name: 'confirm_scope', capability: 'sample.kinds', access: 'read'}, {name: 'save_scope', capability: 'sample.kinds', access: 'write'}];
const KINDS = [{kind: 'note', instructions: PREAMBLE, check: 'confirm_scope'}];
/** What the declaration above becomes once it is checked. */
const DECLARED: PluginSubmissionKind = {kind: 'note', instructions: PREAMBLE, check: {operation: 'confirm_scope', capability: 'sample.kinds'}};
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
// Confirms the scope of a session of the sample kind exactly as Core states it.
const SCOPE = {conversationId: '10000000-0000-4000-8000-000000000c01', resourceId: 'item-1', submission: {requestId: '10000000-0000-4000-8000-000000000c02', scope: {snapshotId: 'snapshot-1'}}};
await serveBackend({
  async confirm_scope({payload}) {
    if (payload.resourceId === 'broken') throw new BackendFailure('sample_broken', 'cannot answer');
    if (JSON.stringify(payload) !== JSON.stringify(SCOPE)) throw new BackendFailure('unbound', 'outside the scope');
    return {confirmed: true};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
async function packageWithKinds(f: Fixture, id: string, kinds: readonly {readonly kind: string}[]): Promise<void> {
  await writePackage(join(f.packages, id), id, [], {
    agent: {submissionKinds: kinds.map(kind => ({...kind, instructions: PREAMBLE, check: 'confirm_scope'}))},
    backend: BACKEND, statements: {}, operations: [['confirm_scope', 'read']],
  });
}

test('the submission kinds are checked with the package data: each names a kind once, declares the preamble of its instructions and a read operation that confirms its scope', () => {
  const field = (value: unknown, operations: readonly PluginDataOperation[] = OPERATIONS, backend = true): string => {
    try {decodeSubmissionKinds(value, operations, backend, name => {throw new Error(name);}); return 'accepted';} catch (cause) {return (cause as Error).message;}
  };
  assert.deepEqual(decodeSubmissionKinds(undefined, [], false, () => assert.fail('nothing to reject')), []);
  assert.deepEqual(decodeSubmissionKinds(KINDS, OPERATIONS, true, () => assert.fail('a valid declaration')),
    [{kind: 'note', instructions: PREAMBLE, check: {operation: 'confirm_scope', capability: 'sample.kinds'}}]);
  // The section, then an item of the section.
  assert.deepEqual([field(null), field([]), field(Array.from({length: 17}, () => KINDS[0])), field(KINDS, OPERATIONS, false), field([{kind: 'note'}]), field([{kind: 'note', instructions: PREAMBLE}])],
    ['agent.submissionKinds', 'agent.submissionKinds', 'agent.submissionKinds', 'agent.submissionKinds', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].check']);
  assert.deepEqual([field([{kind: 1, instructions: PREAMBLE, check: 'confirm_scope'}]), field([{kind: '1note', instructions: PREAMBLE, check: 'confirm_scope'}]), field([{kind: 'a.b:c', instructions: PREAMBLE, check: 'confirm_scope'}, {kind: 'a.b:c', instructions: PREAMBLE, check: 'confirm_scope'}])],
    ['agent.submissionKinds[0].kind', 'agent.submissionKinds[0].kind', 'agent.submissionKinds[1].kind']);
  // The preamble is text: not blank, within 8 KiB, and free of control characters but tabs and newlines.
  assert.deepEqual([field([{kind: 'note', check: 'confirm_scope'}]), field([{kind: 'note', instructions: ' \n ', check: 'confirm_scope'}]), field([{kind: 'note', instructions: 'a\u0000b', check: 'confirm_scope'}]), field([{kind: 'note', instructions: 'x'.repeat(8193), check: 'confirm_scope'}])],
    ['agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions']);
  assert.deepEqual(decodeSubmissionKinds([{kind: 'a.b:c', instructions: 'Tab\tand newline\n', check: 'confirm_scope'}], OPERATIONS, true, () => assert.fail('text with tabs and newlines')),
    [{kind: 'a.b:c', instructions: 'Tab\tand newline\n', check: {operation: 'confirm_scope', capability: 'sample.kinds'}}]);
  // The scope is confirmed by an operation the package declares as a read.
  const scope = {kind: 'note', instructions: PREAMBLE};
  assert.deepEqual([field([{...scope, check: 'missing'}]), field([{...scope, check: 'save_scope'}]), field([{...scope, check: 1}]), field([{...scope, check: 'confirm_scope'}], [], true)],
    ['agent.submissionKinds[0].check', 'agent.submissionKinds[0].check', 'agent.submissionKinds[0].check', 'agent.submissionKinds[0].check']);
});

/** One application start over the fixture's packages: the catalog and the data service as
 * the application composes them, then the store opened with what the composition attached. */
async function launch(f: Fixture): Promise<{store: AppStore; reports: readonly string[]}> {
  const runtime = await openNoteProjectionRuntime(), reports: string[] = [];
  // The scheme handler is registered here and never asked anything in these tests.
  const platform = {protocol: {handle() {}}, resourceDirectory: async () => '/synthetic/unopened/resources',
    appDataDirectory: async () => '/synthetic/unopened/data', resolveAsset: async () => null, configuredHeaders: undefined,
    report(message: string) {reports.push(message);}} as unknown as RuntimePluginPlatform;
  const catalog = new RuntimePluginCatalog(process.env[DIRECTORY_VARIABLE] ?? null);
  const app = {platform, catalog, pluginData: new PluginDataService(catalog)};
  const attached = await attachPluginData(app, {...sources(), noteProjectionRuntime: runtime});
  // The packages' tables are prepared the way the application prepares them, so their operations can run.
  const pluginData = (await Promise.all((await catalog.discover()).packages.map(package_ => app.pluginData.declaration(package_.packageKey)))).filter(data => data !== undefined);
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...attached, pluginData}));
  app.pluginData.attach(store);
  // The fixture closes the application before it removes the database files.
  f.closers.push(async () => {await app.pluginData.shutdown(); await store.sharedAgentConnection().close(); await catalog[Symbol.asyncDispose](); runtime.close();});
  return {store, reports};
}
function pluginDirectory(t: TestContext, f: Fixture): void {
  const prior = process.env[DIRECTORY_VARIABLE]; process.env[DIRECTORY_VARIABLE] = f.packages;
  t.after(() => {if (prior === undefined) delete process.env[DIRECTORY_VARIABLE]; else process.env[DIRECTORY_VARIABLE] = prior;});
}

test('one application start gives a kind to the package that alone provides it; the package confirms the scope of a session of its kind there', async t => {
  const f = await fixture(t);
  await packageWithKinds(f, ID, KINDS);
  await packageWithKinds(f, 'sample-twins', [{kind: KINDS[0]!.kind}, {kind: 'templateCatalog'}]);
  pluginDirectory(t, f);
  const h = await launch(f);
  assert.deepEqual(h.store.sessionKindInventory(), {complete:true, conflicts:['note']});
  const kinds = h.store.sessionKinds();
  assert.ok(kinds !== null);
  // Both claim the note, so neither provides it; the object has one claimant.
  assert.deepEqual([kinds.provider(KINDS[0]!.kind), kinds.provider('templateCatalog')?.pluginId, kinds.provider('structuredObject')],
    [null, 'sample-twins', null]);
  assert.deepEqual(h.reports, ['提交类型有多个提供方，这些类型没有提供方：note']);
  // The instructions of a provided kind: the declared preamble, then the fragments every host of Core ends with.
  assert.equal(kinds.instructions('templateCatalog'), hostInstructions(PREAMBLE));
  assert.equal(kinds.instructions(KINDS[0]!.kind), null, 'a kind without a provider has no instructions');
  assert.equal(h.store.withSessionKinds(undefined).sessionKinds(), null);
  // Without any package providing a kind there is no table at all.
  const idle = async () => assert.fail('nothing to run');
  assert.equal(SessionKindProviders.new([], idle).providers, null);
  assert.deepEqual(SessionKindProviders.new([{pluginId: 'a', packageKey: 'a'.repeat(64), submissionKinds: [DECLARED]}, {pluginId: 'b', packageKey: 'b'.repeat(64), submissionKinds: [DECLARED]}], idle).conflicts, [DECLARED.kind]);

  // The scope of a session reaches the provider's operation as Core states it: the
  // conversation, the resource, the saved submission and the scope claimed for it, which
  // only the provider reads. Anything else is outside the scope.
  const scope = {conversationId: '10000000-0000-4000-8000-000000000c01', resourceId: 'item-1', submission: {requestId: '10000000-0000-4000-8000-000000000c02', scope: {snapshotId: 'snapshot-1'}}};
  await kinds.check('templateCatalog', scope);
  const refused = (kind: 'unbound' | 'unavailable') => (cause: unknown) => cause instanceof SessionKindFailure && cause.kind === kind;
  await assert.rejects(kinds.check('templateCatalog', {...scope, submission: null}), refused('unbound'));
  await assert.rejects(kinds.check('templateCatalog', {...scope, resourceId: 'another'}), refused('unbound'));
  await assert.rejects(kinds.check('templateCatalog', {...scope, resourceId: 'broken'}), refused('unavailable'));
  // A kind without a provider has no operation to ask.
  await assert.rejects(kinds.check(KINDS[0]!.kind, scope), refused('unavailable'));
  assert.deepEqual(h.reports, ['提交类型有多个提供方，这些类型没有提供方：note'], 'a scope check reports nothing');
});
