// A package declares the kind of context source it reads on demand for Agent sessions
// (plan 4.5). Core checks the declaration with the package's data, asks the package for
// the current content of each source of that kind which a tool selects, and evaluates
// the tool over that content as it does for any source. A source the package could not
// read is an error result for the model, and the turn goes on. The package below is one
// Core has never seen.
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {attachPluginData, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {decodeContextSources, type PluginContextSource} from '../../src/plugin-data/context-sources.mts';
import {RESOURCE_KINDS, type Resource, type ResourceKind} from '../../src/agent/context-session/sources/contracts.mts';
import {ContextSourceProviders} from '../../src/agent/context-session/source-providers.mts';
import {searchCatalog, searchResources} from '../../src/agent/context-session/index.mts';
import {Error as ContextSessionError} from '../../src/agent/context-session/error.mts';
import {grants} from '../../src/agent/context-session/resource-grants.mts';
import {askLabels, labelIdentity} from '../../src/agent/context-session/label-questions.mts';
import {ResourceTools, registration as resourceRegistration} from '../../src/agent/context-session/resource-tools.mts';
import {insertIn, read as readSubmission, SqliteSubmissionStore} from '../../src/agent/repository/submissions.mts';
import {SqliteSteeringStore} from '../../src/agent/repository/steering.mts';
import {SqliteConversationStore} from '../../src/agent/repository/index.mts';
import {AgentSessionService} from '../../src/agent/service.mts';
import {AgentExecution} from '../../src/agent/execution.mts';
import {executionModeForModel, executionProfileForHost} from '../../src/agent/execution-profile.mts';
import {RejectingToolExecutor} from '../../src/agent/composed-tools.mts';
import {registration as applicationRegistration} from '../../src/agent/skills/application.mts';
import {pluginToolRegistration} from '../../src/agent/plugin-tools.mts';
import {GENERAL} from '../../src/agent/host-instructions.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {fixture, json, sdk, sha, writePackage, type Fixture, type Statement} from './plugin-data-fixture.mts';
import {Transport} from '../original/agent/note-submission-original/runner-fixture.mts';

const ID = 'sample-pages', CAPABILITY = 'sample.sources', OPERATION = 'read_page';
/** Five pages of the package. The last digit of an id tells its backend how to answer. */
const PAGE = (digit: number) => `10000000-0000-4000-8000-00000000000${digit}`;
const TITLES = ['Page one', 'Page two', 'Page refusing', 'Page losing', 'Page misshapen'] as const;
const BODIES = ['The first page mentions zephyr.', 'The second page mentions zephyr too.', '', '', ''] as const;
const MIGRATION = 'create table sample_pages__pages (id text primary key, body text not null, revision integer not null);';
const SHELVES = 'sample-shelves', INDEX = 'sample-index', SEARCH = 'search_shelves';
/** The same page table, under each package's own prefix: a package's tables are the ones that carry it. */
const tableOf = (id: string) => `${id.replaceAll('-', '_')}__pages`;
const migrationOf = (id: string) => `create table ${tableOf(id)} (id text primary key, body text not null, revision integer not null);`;
const statementsOf = (id: string): Record<string, Statement> => ({get: ['read', `select body, revision from ${tableOf(id)} where id = ?1`, [['text', false]], [['text', false], ['integer', false]]]});
/** A search question answered with one candidate whose label names the operation asked, the kind it was asked for and the query, so a test can see what the package received. */
const SEARCH_HANDLER = `  async ${SEARCH}({payload, operation}) {
    const request = payload.request;
    if (request.question !== 'search') throw new BackendFailure('unavailable', '这个包只回答搜索问询。');
    if (request.query === 'crash') process.exit(3);
    if (request.query === 'misshapen') return {not: 'a search'};
    const resource = request.kind === 'paper' ? {kind: 'paper', resourceId: 'served-item', attachmentId: 'served-att', pageIndex: null}
      : request.kind === 'manuscriptFile' ? {kind: 'manuscriptFile', resourceId: ${JSON.stringify(PAGE(2))}, path: 'served.tex'}
      : request.kind === ${JSON.stringify(RESOURCE_KINDS[0])} || request.kind === ${JSON.stringify(RESOURCE_KINDS[1])}
        ? {kind: request.kind, resourceId: ${JSON.stringify(PAGE(3))}, parts: [], newMemberAccess: 'readWrite', groupAccess: 'readWrite'}
        : {kind: request.kind, resourceId: ${JSON.stringify(PAGE(3))}};
    return {candidates: [{resource, label: [operation, request.kind, request.query].join(' ')}]};
  },
`;
const STATEMENTS: Record<string, Statement> = {
  get: ['read', 'select body, revision from sample_pages__pages where id = ?1', [['text', false]], [['text', false], ['integer', false]]],
};
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
${SEARCH_HANDLER}  async ${OPERATION}({payload, read}) {
    const request = payload.request, last = request.resourceId.slice(-1);
    if (request.kind !== 'note') throw new BackendFailure('unavailable', '这个包不提供这类上下文来源。');
    if (last === '3') throw new BackendFailure('conflict', '这一页在读取时已改变。', {page: request.resourceId});
    if (last === '4') process.exit(3);
    if (last === '5') return {not: 'a context source'};
    const rows = await read('get', [text(request.resourceId)]);
    if (rows.length === 0) throw new BackendFailure('not_found', '没有这一页。');
    // The text names the kind it was asked for, so a test can see what the package received.
    return {sourceId: 'sample:' + request.resourceId, kind: 'note', resourceId: request.resourceId, revision: 'r' + rows[0][1].value, anchor: null,
      text: rows[0][0].value + ' [' + request.kind + ']'};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const SOURCES = [{kind: 'note', operation: OPERATION}];
const call = (name: string, args: JsonValue): ToolCall => {
  const value: ToolCall = {callId: 'call-1', name, namespace: null, arguments: args} as unknown as ToolCall;
  return value;
};
type Answer = {readonly isError: boolean; readonly value: Record<string, unknown>};
const output = (result: {readonly content: string; readonly is_error: boolean}): Answer => ({isError: result.is_error, value: JSON.parse(result.content) as Record<string, unknown>});
const page = (digit: number): Resource => ({kind: 'note', resourceId: PAGE(digit)});

async function prepare(t: TestContext): Promise<Fixture> {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, [MIGRATION], {backend: BACKEND, statements: STATEMENTS, operations: [[OPERATION, 'read']], capability: CAPABILITY, agent: {contextSources: SOURCES}});
  return f;
}
/** The application's plugin directory for one test, restored afterwards. */
function pluginDirectory(t: TestContext, f: Fixture): void {
  const prior = process.env[DIRECTORY_VARIABLE]; process.env[DIRECTORY_VARIABLE] = f.packages;
  t.after(() => {if (prior === undefined) delete process.env[DIRECTORY_VARIABLE]; else process.env[DIRECTORY_VARIABLE] = prior;});
}
interface Launch {readonly store: AppStore; readonly reports: readonly string[]; readonly close: () => Promise<void>}
/** One application start over the fixture's packages: the catalog and the data service
 * as the application composes them, the composition function the application runs, then
 * the store opened with what it attached. The trace host and the native preview have no
 * part in context sources and are not started. */
async function launch(f: Fixture): Promise<Launch> {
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
  let closed = false;
  // The fixture closes the application before it removes the database files.
  f.closers.push(() => close());
  const close = async () => {if (closed) return; closed = true; await app.pluginData.shutdown(); await store.sharedAgentConnection().close();
    await app.catalog[Symbol.asyncDispose](); runtime.close();};
  return {store, reports, close};
}
async function sql<T>(store: AppStore, operation: (db: Awaited<ReturnType<AppStore['connection']>>['raw']) => Promise<T>): Promise<T> {
  const guard = await store.connection();
  try {return await operation(guard.raw);} finally {await guard.close();}
}
/** The pages the sessions name in Core's records. The page's own text is what
 * Core reads when no package provides the kind. */
async function seedPages(store: AppStore): Promise<void> {
  await sql(store, async db => {
    for (const [index, title] of TITLES.entries()) {
      const digit = index + 1;
      await db.run("insert into note_pages(id,title,created_at,updated_at) values (?1,?2,'now','now')", [PAGE(digit), title]);
      await db.run("insert into note_blocks(id,scope_kind,page_id,block_type,content_json,plain_text,created_at,updated_at) values (?1,'page',?2,'paragraph',?3,?4,'now','now')",
        [PAGE(digit), PAGE(digit), JSON.stringify({kind: 'inline', items: [{type: 'text', text: BODIES[index], styles: []}]}), BODIES[index]]);
    }
  });
}
/** The pages, and the bodies the `sample-pages` package keeps in its own table. */
async function seed(store: AppStore): Promise<void> {
  await seedPages(store);
  await sql(store, async db => {
    for (const [index] of TITLES.entries()) {const digit = index + 1; await db.run("insert into sample_pages__pages (id, body, revision) values (?1, ?2, ?3)", [PAGE(digit), BODIES[index], digit]);}
  });
}
/** A saved submission whose context names these pages. A source on its own is a
 * grant: its body is left to the tools, which is what the package is asked for. */
function session(store: AppStore, resources: readonly Resource[]): Promise<SubmissionRecord> {
  return sql(store, async db => {
    const conversation = randomUUID();
    await db.exec('begin immediate');
    try {
      await db.run("insert into agent_conversations(id,title) values (?1,'Fixture')", [conversation]);
      const record = await insertIn(db, conversation, randomUUID(), {remoteCompactionV2: null, text: 'Explain the sources', userInput: [], skillInstructions: [],
        model: {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null}, reasoningEffort: null, serviceTier: null, context: await grants(db, resources, null),
        instructions: [], instructionConfigs: [], skills: []});
      await db.exec('commit');
      return record;
    } catch (cause) {await db.exec('rollback'); throw cause;}
  });
}
/** The identity the context gave a listed page. */
async function sourceId(store: AppStore, record: SubmissionRecord, name: string): Promise<string> {
  const listed = await new ResourceTools(store, record, null).evaluate(call('research_list_sources', {})) as {sources: {fileId?: string; sourceId: string; name?: string}[]};
  const found = listed.sources.find(source => source.name === name);
  assert.ok(found !== undefined, `the context must list ${name}`);
  return found.sourceId;
}
/** The body of the context session start, with the model transport supplied by the test. */
async function startTurn(store: AppStore, sessions: AgentSessionService, record: SubmissionRecord, transport: Transport) {
  const profile = executionProfileForHost(record.input.model, executionModeForModel(record.input.model, record.input.reasoningEffort), 'General').withSubmissionCompaction(record.input);
  let tools = OwnedToolRegistration.new([], new RejectingToolExecutor());
  tools = await applicationRegistration(store, record, tools); tools = await resourceRegistration(store, record, tools); tools = await pluginToolRegistration(store, tools);
  await using execution = new AgentExecution({mcpOwner: null, stopHooks: null, compactionHooks: null, compactionStrategy: profile.compactionStrategy(transport),
    model: record.input.model, transport, hostTools: tools, systemInstructions: GENERAL, limits: profile.limits, maxOutputTokens: profile.max_output_tokens, maxInputBytes: profile.max_input_bytes});
  return execution.startWithSteering(sessions, SqliteSubmissionStore.forApp(store), record.conversation_id, record.request_id, new SqliteSteeringStore(store.sharedAgentConnection()));
}

test('the context sources are checked with the package data: each names a kind of a context source and a declared read operation', () => {
  const operations: readonly PluginDataOperation[] = [{name: 'read_it', capability: CAPABILITY, access: 'read'}, {name: 'write_it', capability: CAPABILITY, access: 'write'}];
  const field = (value: unknown, backend = true): string => {
    try {decodeContextSources(value, operations, backend, name => {throw new Error(name);}); return 'ok';}
    catch (cause) {return cause instanceof Error ? cause.message : String(cause);}
  };
  const source = (overrides: Record<string, unknown>) => [{kind: 'note', operation: 'read_it', ...overrides}];
  // Nothing declared is no source; a declared one is kept with its operation and capability.
  assert.equal(field(undefined), 'ok');
  assert.deepEqual(decodeContextSources(source({}), operations, true, () => assert.fail('valid')), [{kind: 'note', operation: 'read_it', capability: CAPABILITY}]);
  // The list itself, and the backend it needs.
  assert.deepEqual([field('note'), field([]), field(Array.from({length: RESOURCE_KINDS.length + 1}, () => ({kind: 'note', operation: 'read_it'}))), field(source({}), false)],
    ['agent.contextSources', 'agent.contextSources', 'agent.contextSources', 'agent.contextSources']);
  // Each field of a source: a kind a context can name, once, and an operation that reads.
  assert.deepEqual([
    field(['note']), field([{kind: 'note', operation: 'read_it', extra: 1}]), field(source({kind: 'Chapter'})), field(source({kind: 7})),
    field([...source({kind: 'note'}), ...source({kind: 'note'})]), field(source({operation: 'unknown'})), field(source({operation: 'write_it'})), field(source({operation: 3})),
  ], ['agent.contextSources[0]', 'agent.contextSources[0]', 'agent.contextSources[0].kind', 'agent.contextSources[0].kind', 'agent.contextSources[1].kind',
    'agent.contextSources[0].operation', 'agent.contextSources[0].operation', 'agent.contextSources[0].operation']);
  // A search question is declared like the content read (plan 6.5, second slice): a read operation of the package, kept with its capability. One entry may carry both.
  assert.deepEqual(decodeContextSources([{kind: 'paper', operation: 'read_it', search: 'read_it'}, {kind: 'manuscriptFile', search: 'read_it'}], operations, true, () => assert.fail('valid')),
    [{kind: 'paper', operation: 'read_it', capability: CAPABILITY, search: 'read_it', searchCapability: CAPABILITY}, {kind: 'manuscriptFile', search: 'read_it', searchCapability: CAPABILITY}]);
  // Labels use their own declared read operation and do not require a content reader.
  assert.deepEqual(decodeContextSources([{kind: 'note', label: 'read_it'}], operations, true, () => assert.fail('valid label')),
    [{kind: 'note', label: 'read_it', labelCapability: CAPABILITY}]);
  assert.deepEqual(['write_it', 'unknown', 3, null].map(label => field([{kind: 'note', label}])),
    Array(4).fill('agent.contextSources[0].label'));
  assert.deepEqual(decodeContextSources([{kind: 'note', inventory: 'read_it'}], operations, true, () => assert.fail('valid inventory')),
    [{kind: 'note', inventory: 'read_it', inventoryCapability: CAPABILITY}]);
  assert.deepEqual(['write_it', 'unknown', 3, null].map(inventory => field([{kind: 'note', inventory}])),
    Array(4).fill('agent.contextSources[0].inventory'));
  assert.deepEqual(decodeContextSources([{kind: 'note', descriptor: 'read_it'}], operations, true, () => assert.fail('valid descriptor')),
    [{kind: 'note', descriptor: 'read_it', descriptorCapability: CAPABILITY}]);
  assert.deepEqual(['write_it', 'unknown', 3, null].map(descriptor => field([{kind: 'note', descriptor}])),
    Array(4).fill('agent.contextSources[0].descriptor'));
  assert.deepEqual(decodeContextSources([{kind: 'note', ownerNotes: 'read_it'}], operations, true, () => assert.fail('valid ownerNotes')),
    [{kind: 'note', ownerNotes: 'read_it', ownerNotesCapability: CAPABILITY}]);
  assert.deepEqual(['write_it', 'unknown', 3, null].map(ownerNotes => field([{kind: 'note', ownerNotes}])),
    Array(4).fill('agent.contextSources[0].ownerNotes'));
  // The search, too, is an operation that reads; an entry with no read and no question answers nothing.
  assert.deepEqual([field([{kind: 'paper'}]), field(source({operation: undefined})), field([{kind: 'paper', search: 'write_it'}]), field([{kind: 'paper', search: 'unknown'}]),
    field([{kind: 'paper', search: 3}]), field([{kind: 'paper', search: 'read_it', extra: 1}])],
  ['agent.contextSources[0].operation', 'agent.contextSources[0].operation', 'agent.contextSources[0].search', 'agent.contextSources[0].search', 'agent.contextSources[0].search', 'agent.contextSources[0]']);
});

test('label observations use a backend read and reject malformed or foreign identities', {timeout: 15000}, async t => {
  const f = await fixture(t);
  const backend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({async label_source({payload, read}) {
  await read('get', [{kind: 'text', value: 'probe'}]);
  const resource = payload.request.resource, last = resource.resourceId.slice(-1);
  if (last === '3') return {resource, label: 3};
  if (last === '4') return {resource: {...resource, resourceId: ${JSON.stringify(PAGE(5))}}, label: 'Wrong'};
  return {resource, label: last === '2' ? null : 'from package'};
}}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});`;
  await writePackage(join(f.packages, ID), ID, [MIGRATION], {backend, statements: STATEMENTS, operations: [['label_source', 'read']], capability: CAPABILITY,
    agent: {contextSources: [{kind: 'note', label: 'label_source'}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  const answers = await askLabels(h.store, [page(1), page(2)]);
  assert.equal(answers.get(labelIdentity(page(1))), 'from package');
  assert.equal(answers.get(labelIdentity(page(2))), null);
  for (const digit of [3, 4]) await assert.rejects(askLabels(h.store, [page(digit)]),
    cause => cause instanceof ContextSessionError && cause.kind === 'Unavailable');
});

test('one application start offers each package for the kinds it alone claims; a kind two packages claim stays with Core and is reported', async t => {
  const f = await prepare(t);
  await writePackage(join(f.packages, 'sample-twins'), 'sample-twins', [MIGRATION], {backend: BACKEND, statements: STATEMENTS, operations: [[OPERATION, 'read']],
    capability: CAPABILITY, agent: {contextSources: [{kind: 'note', operation: OPERATION}, {kind: 'structuredObject', operation: OPERATION}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  const providers = h.store.contextSourceProviders();
  assert.ok(providers !== null);
  // Both claim the page, so neither is asked; the object has one claimant.
  assert.deepEqual([providers.provider('note'), providers.provider('structuredObject')?.pluginId, providers.provider('templateCatalog')],
    [null, 'sample-twins', null]);
  assert.deepEqual(h.reports, ['上下文来源有多个提供方，改由工作台读取：note']);
  const claim = (pluginId: string, kind: ResourceKind) => ({pluginId, packageKey: pluginId.padEnd(64, '0'),
    contextSources: [{kind, operation: OPERATION, capability: CAPABILITY}] satisfies PluginContextSource[]});
  const never = async () => assert.fail('no read is asked here');
  assert.deepEqual([ContextSourceProviders.new([], never).providers, ContextSourceProviders.new([claim('a', 'note'), claim('b', 'templateCatalog')], never).conflicts],
    [null, []]);
  assert.deepEqual(ContextSourceProviders.new([claim('a', 'note'), claim('b', 'note'), claim('b', 'templateCatalog'), claim('c', 'note')], never).conflicts, ['note']);
});

test('a tool reads and searches the pages through the package; each page is one operation carrying the source as the context names it', async t => {
  const f = await prepare(t); pluginDirectory(t, f);
  const h = await launch(f);
  await seed(h.store);
  const record = await session(h.store, [page(1), page(2)]), owner = new ResourceTools(h.store, record, null);
  const one = await sourceId(h.store, record, TITLES[0]), two = await sourceId(h.store, record, TITLES[1]);
  const read = output(await owner.authorizeAndExecute(call('research_read_source', {sourceId: one})));
  assert.equal(read.isError, false, JSON.stringify(read.value)); assert.equal(read.value.name, TITLES[0]);
  assert.equal((read.value.text as string).includes(BODIES[0] + ' [note]'), true, String(read.value.text));
  // A search reads each selected page through the package and runs over what they state.
  const found = output(await owner.authorizeAndExecute(call('research_search_sources', {query: 'zephyr'})));
  assert.equal(found.isError, false, JSON.stringify(found.value)); assert.equal(found.value.total, 2);
  assert.deepEqual((found.value.matches as {sourceId: string}[]).map(match => match.sourceId).sort(), [one, two].sort());
  const scoped = output(await owner.authorizeAndExecute(call('research_search_sources', {sourceId: one, query: 'second page'})));
  assert.equal(scoped.isError, false, JSON.stringify(scoped.value)); assert.equal(scoped.value.total, 0);
});

test("a source the package could not read is an error result with the package's own failure; the plugin machinery is named apart", async t => {
  const f = await prepare(t); pluginDirectory(t, f);
  const h = await launch(f);
  await seed(h.store);
  const owner = async (digit: number) => {
    const record = await session(h.store, [page(digit)]);
    return {record, tools: new ResourceTools(h.store, record, null), source: await sourceId(h.store, record, TITLES[digit - 1] ?? '')};
  };
  // The failure the package declared for this read.
  const conflict = await owner(3), refused = output(await conflict.tools.authorizeAndExecute(call('research_read_source', {sourceId: conflict.source})));
  assert.deepEqual(refused, {isError: true, value: {error: 'context_source_unavailable', message: '这一页在读取时已改变。', requestId: conflict.record.request_id, turnId: conflict.record.turn_id,
    callId: 'call-1', source: {kind: 'note', resourceId: PAGE(3), pluginId: ID, code: 'conflict', details: {page: PAGE(3)}}}});
  // The backend left during the read: the failure of the machinery. The next read starts a new backend.
  const crash = await owner(4), lost = output(await crash.tools.authorizeAndExecute(call('research_read_source', {sourceId: crash.source})));
  assert.deepEqual([lost.isError, lost.value.error, (lost.value.source as {code: string}).code], [true, 'context_source_unavailable', 'plugin_backend_exited']);
  const main = await owner(1), again = output(await main.tools.authorizeAndExecute(call('research_read_source', {sourceId: main.source})));
  assert.equal(again.isError, false);
  // An answer that is not a context source.
  const shape = await owner(5), invalid = output(await shape.tools.authorizeAndExecute(call('research_read_source', {sourceId: shape.source})));
  assert.deepEqual([invalid.isError, (invalid.value.source as {code: string}).code], [true, 'context_source_invalid']);
  // Without a provider the kind is read as Core always read it: the page's own current text.
  const plain = output(await new ResourceTools(h.store.withContextSourceProviders(undefined), main.record, null).authorizeAndExecute(call('research_read_source', {sourceId: main.source})));
  assert.equal(plain.isError, false, JSON.stringify(plain.value));
  assert.equal((plain.value.text as string).includes(BODIES[0]), true, String(plain.value.text));
  // A cancelled turn does not ask the package.
  await assert.rejects(new ResourceTools(h.store, main.record, null).authorizeAndExecute(call('research_read_source', {sourceId: main.source}), AbortSignal.abort()),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'Canceled');
});

test('a context session turn reads the source through the package and hands the text to the next model request', async t => {
  const f = await prepare(t); pluginDirectory(t, f);
  const h = await launch(f);
  await seed(h.store);
  const record = await session(h.store, [page(1)]), one = await sourceId(h.store, record, TITLES[0]);
  const model = structuredClone(record.input.model);
  const transport = new Transport([
    [{kind: 'started', responseId: 'read', actualModel: model}, {kind: 'toolCallStarted', callId: 'read-1', name: 'research_read_source'},
      {kind: 'toolArgumentsDelta', callId: 'read-1', delta: new TextDecoder().decode(encodeJsonValue({sourceId: one}))}, {kind: 'toolCallCompleted', callId: 'read-1'}, {kind: 'completed', reason: 'toolCalls', endTurn: null}],
    [{kind: 'started', responseId: 'answer', actualModel: structuredClone(model)}, {kind: 'textDelta', text: 'The page mentions zephyr.'}, {kind: 'completed', reason: 'stop', endTurn: null}],
  ]);
  const sessions = new AgentSessionService(new SqliteConversationStore(h.store.sharedAgentConnection(), 'context-source-fixture'));
  const admitted = await startTurn(h.store, sessions, record, transport);
  assert.notEqual(admitted.kind, 'AlreadyStarted'); if (admitted.kind === 'AlreadyStarted') assert.fail('the turn must start');
  assert.equal(await admitted.owned.task.wait(), 'Completed');
  const result = transport.requests[1]?.messages.find(message => message.kind === 'toolResult');
  assert.ok(result?.kind === 'toolResult');
  assert.equal(result.isError, false); assert.equal(result.content.includes(BODIES[0]), true, result.content);
});

test('after a restart the session is read by its original bytes, and its read completes through a backend started afresh', async t => {
  const f = await prepare(t); pluginDirectory(t, f);
  const first = await launch(f);
  await seed(first.store);
  const record = await session(first.store, [page(1)]), one = await sourceId(first.store, record, TITLES[0]), request = call('research_read_source', {sourceId: one});
  const before = output(await new ResourceTools(first.store, record, null).authorizeAndExecute(request));
  // What the application stored for the session: the saved submission and its items.
  const stored = (store: AppStore) => sql(store, async db => ({
    submission: json(await db.get('select * from agent_submissions where conversation_id=?1 and request_id=?2', [record.conversation_id, record.request_id])),
    items: String((await db.get('select count(*) as count from agent_items where conversation_id=?1', [record.conversation_id]))?.count),
  }));
  const saved = await stored(first.store);
  await first.close();
  const second = await launch(f);
  assert.deepEqual(await stored(second.store), saved);
  assert.equal(second.store.contextSourceProviders()?.provider('note')?.pluginId, ID);
  const reread = await sql(second.store, db => readSubmission(db, record.conversation_id, record.request_id));
  assert.ok(reread !== null, 'the submission is still there'); if (reread === null) assert.fail('the submission is still there');
  const reopened = new ResourceTools(second.store, reread, null);
  assert.deepEqual(output(await reopened.authorizeAndExecute(request)), before);
  // The read is the package's current answer, not a copy of before the restart.
  await sql(second.store, db => db.run("update sample_pages__pages set body='Changed while the application was closed.', revision=2 where id=?1", [PAGE(1)]));
  const changed = output(await reopened.authorizeAndExecute(request));
  assert.equal(changed.isError, false, JSON.stringify(changed.value));
  assert.equal((changed.value.text as string).includes('Changed while the application was closed.'), true, String(changed.value.text));
});

const searchRefused = (kind: string) => (cause: unknown) => cause instanceof ContextSessionError && cause.kind === kind && cause.toWire() === kind.slice(0, 1).toLowerCase() + kind.slice(1);
test('the resource search asks a package through its backend for the kinds it declares a search for, under the search operation', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, SHELVES), SHELVES, [migrationOf(SHELVES)], {backend: BACKEND, statements: statementsOf(SHELVES), operations: [[OPERATION, 'read'], [SEARCH, 'read']], capability: CAPABILITY,
    agent: {contextSources: [{kind: 'paper', operation: OPERATION, search: SEARCH}, {kind: 'manuscriptFile', search: SEARCH}, {kind: 'structuredObject', operation: OPERATION}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  await seedPages(h.store);
  const providers = h.store.contextSourceProviders();
  assert.ok(providers !== null);
  // The entry keeps its content read and its question apart.
  const paper = providers.provider('paper'), file = providers.provider('manuscriptFile');
  assert.deepEqual([paper?.pluginId, paper?.operation, paper?.search, paper?.searchCapability, file?.operation, file?.search, file?.searchCapability],
    [SHELVES, OPERATION, SEARCH, CAPABILITY, undefined, SEARCH, CAPABILITY]);
  // Papers, then the notes Core reads itself, then files. A kind that has a content read is still asked under the search operation.
  const plain = await searchResources(h.store.withContextSourceProviders(undefined), 'page');
  assert.equal(plain.length, 5, JSON.stringify(plain)); assert.ok(plain.every(row => row.resource.kind === 'note'));
  const served = (kind: 'paper' | 'manuscriptFile') => ({resource: kind === 'paper' ? {kind, resourceId: 'served-item', attachmentId: 'served-att', pageIndex: null}
    : {kind, resourceId: PAGE(2), path: 'served.tex'}, label: `${SEARCH} ${kind} page`}) as const;
  assert.deepEqual(await searchResources(h.store, 'page'), [served('paper'), ...plain, served('manuscriptFile')]);
  // The backend left during the ask, or answered something that is not the kind's candidates: the search's storage failure, as every caller maps it.
  for (const query of ['crash', 'misshapen']) await assert.rejects(searchResources(h.store, query), searchRefused('Unavailable'));
  // The next search starts a backend afresh.
  assert.deepEqual(await searchResources(h.store, 'page'), [served('paper'), ...plain, served('manuscriptFile')]);
});

test('a kind whose provider declares only a question is read by Core as it always was', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, INDEX), INDEX, [migrationOf(INDEX)], {backend: BACKEND, statements: statementsOf(INDEX), operations: [[OPERATION, 'read'], [SEARCH, 'read']], capability: CAPABILITY,
    agent: {contextSources: [{kind: 'note', search: SEARCH}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  await seedPages(h.store);
  // The kind has a provider, but one with no content read: nothing of the content is the package's.
  const provider = h.store.contextSourceProviders()?.provider('note');
  assert.deepEqual([provider?.pluginId, provider?.operation, provider?.search], [INDEX, undefined, SEARCH]);
  const record = await session(h.store, [page(1), page(2)]), owner = new ResourceTools(h.store, record, null), one = await sourceId(h.store, record, TITLES[0]);
  // The page's own current text, as Core reads it — not the text the package's content operation would state.
  const read = output(await owner.authorizeAndExecute(call('research_read_source', {sourceId: one})));
  assert.equal(read.isError, false, JSON.stringify(read.value));
  assert.equal((read.value.text as string).includes(BODIES[0]), true, String(read.value.text)); assert.equal((read.value.text as string).includes('[note]'), false, String(read.value.text));
  const found = output(await owner.authorizeAndExecute(call('research_search_sources', {query: 'zephyr'})));
  assert.equal(found.isError, false, JSON.stringify(found.value)); assert.equal(found.value.total, 2);
});

test('catalog search asks group kinds declaring search through their backend and appends Core template catalog entries', async t => {
  const f = await fixture(t);
  const firstGroup = RESOURCE_KINDS[0]!, secondGroup = RESOURCE_KINDS[1]!;
  await writePackage(join(f.packages, SHELVES), SHELVES, [migrationOf(SHELVES)], {backend: BACKEND, statements: statementsOf(SHELVES), operations: [[OPERATION, 'read'], [SEARCH, 'read']], capability: CAPABILITY,
    agent: {contextSources: [{kind: firstGroup, search: SEARCH}, {kind: secondGroup, search: SEARCH}]}});
  pluginDirectory(t, f);
  const h = await launch(f);
  await seedPages(h.store);
  const results = await searchCatalog(h.store, 'Page');
  assert.equal(results[0]?.resource.kind, firstGroup);
  assert.equal(results[0]?.label, `${SEARCH} ${firstGroup} Page`);
  assert.equal(results.filter(row => row.resource.kind === 'noteGroup').length, 5);
  assert.equal(results.at(-1)?.resource.kind, secondGroup);
  assert.equal(results.at(-1)?.label, `${SEARCH} ${secondGroup} Page`);
  const all = await searchCatalog(h.store, '');
  assert.equal(all.at(-1)?.resource.kind, 'templateCatalog');
  await assert.rejects(searchCatalog(h.store, 'x'.repeat(513)), searchRefused('InvalidInput'));
  for (const query of ['crash', 'misshapen']) await assert.rejects(searchCatalog(h.store, query), searchRefused('Unavailable'));
});
