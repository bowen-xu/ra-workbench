// A package declares the kinds of submission it provides sessions of (plan 4.5, third
// extension point). The kind is the resource kind a conversation binding names. The
// package declares the preamble of the instructions of a session of that kind, and Core
// appends the fragments every host shares. The packages below are ones Core has never seen.
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {attachPluginData, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {decodeSubmissionKinds} from '../../src/plugin-data/submission-kinds.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {hostInstructions, NOTES} from '../../src/agent/host-instructions.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {fixture, writePackage, type Fixture} from './plugin-data-fixture.mts';

const ID = 'sample-kinds', PREAMBLE = 'You are a synthetic assistant for one kind of submission.\n\n';
const KINDS = [{kind: 'note', instructions: PREAMBLE}];

test('the submission kinds are checked with the package data: each names a kind once and declares the preamble of its instructions', () => {
  const field = (value: unknown): string => {try {decodeSubmissionKinds(value, name => {throw new Error(name);}); return 'accepted';} catch (cause) {return (cause as Error).message;}};
  assert.deepEqual(decodeSubmissionKinds(undefined, () => assert.fail('nothing to reject')), []);
  assert.deepEqual(decodeSubmissionKinds(KINDS, () => assert.fail('a valid declaration')), KINDS);
  // The section, then a field of the item.
  assert.deepEqual([field(null), field([]), field(Array.from({length: 17}, () => KINDS[0])), field([{kind: 'note'}]), field([{kind: 'note', instructions: PREAMBLE, operation: 'read'}])],
    ['agent.submissionKinds', 'agent.submissionKinds', 'agent.submissionKinds', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0]']);
  assert.deepEqual([field([{kind: 1, instructions: PREAMBLE}]), field([{kind: '1note', instructions: PREAMBLE}]), field([{kind: 'a.b:c', instructions: PREAMBLE}, {kind: 'a.b:c', instructions: PREAMBLE}])],
    ['agent.submissionKinds[0].kind', 'agent.submissionKinds[0].kind', 'agent.submissionKinds[1].kind']);
  // The preamble is text: not blank, within 8 KiB, and free of control characters but tabs and newlines.
  assert.deepEqual([field([{kind: 'note'}]), field([{kind: 'note', instructions: ' \n '}]), field([{kind: 'note', instructions: 'a\u0000b'}]), field([{kind: 'note', instructions: 'x'.repeat(8193)}])],
    ['agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions', 'agent.submissionKinds[0].instructions']);
  assert.deepEqual(decodeSubmissionKinds([{kind: 'a.b:c', instructions: 'Tab\tand newline\n'}], () => assert.fail('text with tabs and newlines')), [{kind: 'a.b:c', instructions: 'Tab\tand newline\n'}]);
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
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), attached));
  app.pluginData.attach(store);
  // The fixture closes the application before it removes the database files.
  f.closers.push(async () => {await app.pluginData.shutdown(); await store.sharedAgentConnection().close(); await catalog[Symbol.asyncDispose](); runtime.close();});
  return {store, reports};
}
function pluginDirectory(t: TestContext, f: Fixture): void {
  const prior = process.env[DIRECTORY_VARIABLE]; process.env[DIRECTORY_VARIABLE] = f.packages;
  t.after(() => {if (prior === undefined) delete process.env[DIRECTORY_VARIABLE]; else process.env[DIRECTORY_VARIABLE] = prior;});
}

test('one application start gives a kind the instructions of the package that alone provides it; a kind two packages claim has none and is reported', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, [], {agent: {submissionKinds: KINDS}});
  await writePackage(join(f.packages, 'sample-twins'), 'sample-twins', [], {agent: {submissionKinds: [{kind: KINDS[0]!.kind, instructions: PREAMBLE}, {kind: 'templateCatalog', instructions: 'Synthetic object assistant.\n\n'}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  const kinds = h.store.sessionKinds();
  assert.ok(kinds !== null);
  // Both claim the note, so neither provides it; the object has one claimant.
  assert.deepEqual([kinds.provider(KINDS[0]!.kind), kinds.provider('templateCatalog')?.pluginId, kinds.provider('structuredObject')],
    [null, 'sample-twins', null]);
  assert.deepEqual(h.reports, ['提交类型有多个提供方，这些类型没有提供方：note']);
  // The instructions of a provided kind: the declared preamble, then the fragments every host of Core ends with.
  const convention = await readFile(new URL('../../src/agent/prompts/source-navigation.md', import.meta.url), 'utf8');
  const offered = kinds.instructions('templateCatalog');
  assert.equal(offered, hostInstructions('Synthetic object assistant.\n\n'));
  assert.ok(offered !== null && offered.endsWith(convention) && NOTES.endsWith(convention));
  assert.equal(offered!.slice(-convention.length), NOTES.slice(-convention.length));
  assert.equal(kinds.instructions(KINDS[0]!.kind), null, 'a kind without a provider has no instructions');
  assert.equal(h.store.withSessionKinds(undefined).sessionKinds(), null);
  // Without any package providing a kind there is no table at all.
  assert.equal(SessionKindProviders.new([]).providers, null);
  assert.deepEqual(SessionKindProviders.new([{pluginId: 'a', packageKey: 'a'.repeat(64), submissionKinds: KINDS}, {pluginId: 'b', packageKey: 'b'.repeat(64), submissionKinds: KINDS}]).conflicts, [KINDS[0]!.kind]);
});
