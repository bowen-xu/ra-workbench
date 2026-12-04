// A package declares Agent tools over its own read operations (plan 4.5). Core checks the
// declaration with the package's data before anything runs, offers each tool to a session
// under the package's qualified name, runs it as one operation of the package's backend,
// and keeps a failure the package declared apart from a failure of the plugin machinery.
// The package below is one Core has never seen.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ModelError, type ToolCall} from '@research-assistant/agent-core/model';
import {RunError} from '@research-assistant/agent-core/runner';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import type {PluginDataOperation} from '@research-assistant/workbench-backend-sdk/plugin-data';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginTools, pluginToolRegistration, pluginToolSource, type PluginToolCall} from '../../src/agent/plugin-tools.mts';
import {decodeAgentTools} from '../../src/plugin-data/agent-tools.mts';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimePluginCatalog, RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {RejectingToolExecutor} from '../../src/agent/composed-tools.mts';
import {code, fixture, json, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';
import {fixture as noteFixture, json as jsonText, must} from '../original/agent/note-submission-original/fixture.mts';
import {saved, confirmation, Transport, noteStart, AgentSessionService, SqliteConversationStore} from '../original/agent/note-submission-original/runner-fixture.mts';

const ID = 'sample-lookup';
const TOOL = `${ID}__lookup`;
const STATEMENTS: Record<string, Statement> = {
  insert: ['write', 'insert into sample_lookup__entries (id, label) values (?1, ?2)', [['text', false], ['text', false]], []],
  lookup: ['read', 'select id, label from sample_lookup__entries where id = ?1 order by id', [['text', false]], [['text', false], ['text', false]]],
};
const PARAMETERS: Readonly<Record<string, unknown>> = {type: 'object', properties: {id: {type: 'string', description: 'Entry identifier'}}, required: ['id'], additionalProperties: false};
const AGENT = {tools: [{name: 'lookup', description: 'Look up one entry by its identifier.', parameters: PARAMETERS, operation: 'lookup_entry'}]};
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put_entry({payload, write}) {await write('insert', [text(payload.id), text(payload.label)]); return {id: payload.id};},
  async lookup_entry({payload, read}) {
    if (typeof payload.id !== 'string' || payload.id === '') throw new BackendFailure('invalid_input', '请提供条目标识。');
    const rows = await read('lookup', [text(payload.id)]);
    if (rows.length === 0) throw new BackendFailure('not_found', '没有这一项。', {id: payload.id});
    return {entries: rows.map(([id, label]) => ({id: id.value, label: label.value}))};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const call = (name: string, args: unknown, namespace: string | null = null): ToolCall => {
  const value: ToolCall = {callId: 'call-1', name, namespace, arguments: args} as unknown as ToolCall;
  return value;
};

test('the agent section is checked with the package data: each tool names a declared read operation of a backend', () => {
  const operations: readonly PluginDataOperation[] = [{name: 'read_it', capability: 'sample.storage', access: 'read'}, {name: 'write_it', capability: 'sample.storage', access: 'write'}];
  const field = (value: unknown, backend = true): string => {
    try {decodeAgentTools(value, operations, backend, name => {throw new Error(name);}); return 'ok';}
    catch (cause) {return cause instanceof Error ? cause.message : String(cause);}
  };
  const tool = (overrides: Record<string, unknown>) => ({tools: [{name: 'lookup', description: 'Look up.', parameters: PARAMETERS, operation: 'read_it', ...overrides}]});
  // Nothing declared is no tool; the declared one is kept as declared, with its operation and capability.
  assert.deepEqual([field(undefined), field({}), field({tools: undefined})], ['ok', 'ok', 'ok']);
  assert.deepEqual(decodeAgentTools(tool({}), operations, true, () => assert.fail('valid')), [
    {name: 'lookup', description: 'Look up.', parameters: PARAMETERS, operation: 'read_it', capability: 'sample.storage'}]);
  // The section, its size and the backend it needs.
  assert.deepEqual([field('tools'), field({tool: []}), field({tools: []}), field({tools: Array.from({length: 33}, () => ({name: 'x'}))}), field(tool({}), false)],
    ['agent', 'agent', 'agent.tools', 'agent.tools', 'agent.tools']);
  // Each field of a tool.
  assert.deepEqual([
    field({tools: ['lookup']}), field({tools: [{...tool({}).tools[0], extra: 1}]}),
    field(tool({name: 'Lookup'})), field(tool({name: 'x'.repeat(65)})),
    field({tools: [{...tool({}).tools[0]}, {...tool({}).tools[0]}]}),
    field(tool({description: '  '})), field(tool({description: 'bad\u0001text'})), field(tool({description: 'x'.repeat(8193)})),
    field(tool({parameters: 'object'})), field(tool({parameters: {type: 'string'}})), field(tool({parameters: {type: 'object', p: 'x'.repeat(32768)}})),
    field(tool({operation: 'missing'})), field(tool({operation: 'write_it'})),
  ], ['agent.tools[0]', 'agent.tools[0]', 'agent.tools[0].name', 'agent.tools[0].name', 'agent.tools[1].name', 'agent.tools[0].description',
    'agent.tools[0].description', 'agent.tools[0].description', 'agent.tools[0].parameters', 'agent.tools[0].parameters',
    'agent.tools[0].parameters', 'agent.tools[0].operation', 'agent.tools[0].operation']);
});

test('a tool over a write operation, or an operation the package does not declare, refuses the whole data declaration', async t => {
  const f = await fixture(t);
  for (const [id, operation] of [['sample-writer', 'put_note'], ['sample-missing', 'nowhere']] as const) {
    await writePackage(join(f.packages, id), id, ['create table sample_notes__notes (id text primary key, body text not null, revision integer not null check (revision >= 1));'],
      {agent: {tools: [{name: 'save', description: 'Save.', parameters: {type: 'object'}, operation}]}});
  }
  const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
  t.after(() => service.shutdown());
  const {packages} = await catalog.discover();
  assert.equal(packages.length, 2);
  for (const package_ of packages) {
    await assert.rejects(service.declaration(package_.packageKey), (cause: unknown) => {
      assert.ok(cause instanceof RuntimePluginError && cause.code === 'plugin_data_declaration_invalid', String(cause));
      assert.match(cause.message, /插件数据声明无效：agent\.tools\[0\]\.operation。/u);
      return true;
    });
  }
});

test('a session offers the tool under the package name and runs it as one operation of the package backend', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, ['create table sample_lookup__entries (id text primary key, label text not null);'],
    {backend: BACKEND, statements: STATEMENTS, operations: [['put_entry', 'write'], ['lookup_entry', 'read']], agent: AGENT});
  const app = await start(t, f, 15_000);
  const data = await app.service.declaration(app.packages[0]!.packageKey);
  assert.ok(data);
  assert.deepEqual(data.agentTools, [{name: 'lookup', description: 'Look up one entry by its identifier.', parameters: PARAMETERS, operation: 'lookup_entry', capability: 'sample.storage'}]);

  // The source of every package selected for this run, built once.
  const source = pluginToolSource([data], call_ => app.service.run(call_));
  const set = await source.tools();
  assert.ok(set);
  assert.equal(await source.tools(), set);
  assert.deepEqual(set.definitions, [{namespace: null, name: TOOL, description: 'Look up one entry by its identifier.', parameters: PARAMETERS}]);
  // A package without tools gives no source, and no registration changes without a source.
  const [none, rejecting] = OwnedToolRegistration.new([], new RejectingToolExecutor()).intoParts();
  assert.equal(await pluginToolSource([{...data, agentTools: []}], () => assert.fail('never called')).tools(), null);
  const untouched = OwnedToolRegistration.new(none, rejecting);
  assert.equal(await pluginToolRegistration(app.store, untouched), untouched);

  const seen: PluginToolCall[] = [];
  const tools = PluginTools.new(data, async call_ => {seen.push(call_); return app.service.run(call_);})!;
  assert.equal(json(await app.run('put_entry', {id: 'a', label: 'Alpha'}, 'req-put-1', ID)).id, 'a');
  await app.run('put_entry', {id: 'b', label: 'Beta'}, 'req-put-2', ID);

  // 1. The model's name is the package's qualified one; the answer is the canonical JSON of the operation.
  assert.equal(tools.resolveName(TOOL), 'registered');
  assert.equal(tools.resolveName('lookup'), 'notFound');
  assert.equal(tools.resolveName('sample-lookup__missing'), 'notFound');
  assert.deepEqual(await tools.authorizeAndExecute(call(TOOL, {id: 'b'})), {content: '{"entries":[{"id":"b","label":"Beta"}]}', is_error: false});
  assert.deepEqual(seen, [{packageKey: data.packageKey, capability: 'sample.storage', operation: 'lookup_entry', payload: {id: 'b'}}]);
  // The turn's cancellation travels with the call.
  const controller = new AbortController();
  await tools.authorizeAndExecute(call(TOOL, {id: 'a'}), controller.signal);
  const second: PluginToolCall = seen[1]!;
  assert.equal(second.signal, controller.signal);

  // 2. What the package itself refuses comes back to the model as an error result, with the package's reason.
  assert.deepEqual(await tools.authorizeAndExecute(call(TOOL, {id: 'zzz'})), {content: '{"code":"not_found","id":"zzz","message":"没有这一项。"}', is_error: true});
  assert.deepEqual(await tools.authorizeAndExecute(call(TOOL, {id: 7})), {content: '{"code":"invalid_input","message":"请提供条目标识。"}', is_error: true});

  // 3. Core bounds what travels: the call must name this package's tool and carry a bounded object.
  await assert.rejects(tools.authorizeAndExecute(call('lookup', {id: 'a'})), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolRejected');
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'a'}, 'sample-lookup')), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolRejected');
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, 'a')), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolArguments');
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, ['a'])), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolArguments');
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'x'.repeat(65_536)})), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolArguments');
  assert.equal(seen.length, 4, 'a refused call never reaches the package');
  assert.deepEqual([tools.supportsParallel(call(TOOL, {})), tools.cancellationSafeToDrop(call(TOOL, {}))], [true, true]);

  // 4. The session's registration gets the tool after its own tools; a call reaches the package through it.
  const store = app.store.withAgentToolSource(source);
  const registered = await pluginToolRegistration(store, OwnedToolRegistration.new([{namespace: null, name: 'core_tool', description: 'Core tool.', parameters: {type: 'object'}}], rejecting));
  const [definitions, executor] = registered.intoParts();
  assert.deepEqual(definitions.map(definition => definition.name), ['core_tool', TOOL]);
  // The session's own tool stays with its own executor (here one that answers nothing).
  assert.equal(executor.resolveName('core_tool'), 'notFound');
  assert.equal(executor.resolveName(TOOL), 'registered');
  assert.deepEqual(await executor.authorizeAndExecute(call(TOOL, {id: 'a'})), {content: '{"entries":[{"id":"a","label":"Alpha"}]}', is_error: false});
});

test('a failure of the plugin machinery ends the call as unavailable, and an oversized answer is an error result', async () => {
  const data = {pluginId: ID, packageKey: 'a'.repeat(64), agentTools: [{name: 'lookup', description: 'Look up.', parameters: PARAMETERS, operation: 'lookup_entry', capability: 'sample.storage'}]};
  let answer: (call: PluginToolCall) => Promise<unknown> = async () => ({ok: true});
  const tools = PluginTools.new(data, call_ => {const result: Promise<JsonValue> = answer(call_) as Promise<JsonValue>; return result;});
  assert.ok(tools);
  assert.deepEqual(await tools.authorizeAndExecute(call(TOOL, {id: 'a'})), {content: '{"ok":true}', is_error: false});

  // A failure the package declared keeps its code, message and details.
  answer = async () => {throw new PluginDeclaredError('not_found', '没有这一项。', {id: 'a'});};
  assert.deepEqual(await tools.authorizeAndExecute(call(TOOL, {id: 'a'})), {content: '{"code":"not_found","id":"a","message":"没有这一项。"}', is_error: true});
  // A failure around the operation is not the package's answer.
  answer = async () => {throw new PluginDataError('plugin_backend_exited', '插件后台进程已结束。', 'rolledBack');};
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'a'})), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolUnavailable');
  answer = async () => {throw new PluginDataError('plugin_data_storage_error', '插件数据的提交结果未确认，请重新载入后核对。', 'unknown');};
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'a'})), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolOutcomeUnknown');
  // Any other failure is not the package's answer either: nothing of it reaches the model.
  answer = async () => {throw new TypeError('not a plugin failure');};
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'a'})), (cause: unknown) => cause instanceof RunError && cause.code === 'ToolUnavailable');

  // An answer beyond one mebibyte is not passed on in part without saying so.
  answer = async () => ({entries: ['x'.repeat(600_000), 'y'.repeat(600_000)]});
  const large = await tools.authorizeAndExecute(call(TOOL, {id: 'a'}));
  assert.equal(large.is_error, true);
  assert.equal(JSON.parse(large.content).code, 'result_too_large');

  // A cancelled turn does not start the operation.
  answer = async () => {throw new Error('the cancelled call must not run');};
  await assert.rejects(tools.authorizeAndExecute(call(TOOL, {id: 'a'}), AbortSignal.abort()), (cause: unknown) => cause instanceof ModelError && cause.code === 'Canceled');
});

test('a note session offers the tool to the model, journals the call and hands the answer to the next model request', async t => {
  const f = await noteFixture(t, true), record = await saved(f);
  const data = {pluginId: ID, packageKey: 'a'.repeat(64), agentTools: [{name: 'lookup', description: 'Look up one entry by its identifier.', parameters: PARAMETERS, operation: 'lookup_entry', capability: 'sample.storage'}]};
  const seen: PluginToolCall[] = [];
  const store = f.store.withAgentToolSource(pluginToolSource([data], async call_ => {seen.push(call_); return {entries: [{id: 'a', label: 'Alpha'}]};}));
  const model = structuredClone(record.input.model);
  const transport = new Transport([
    [{kind: 'started', responseId: 'lookup', actualModel: model}, {kind: 'toolCallStarted', callId: 'lookup-1', name: TOOL},
      {kind: 'toolArgumentsDelta', callId: 'lookup-1', delta: jsonText({id: 'a'})}, {kind: 'toolCallCompleted', callId: 'lookup-1'}, {kind: 'completed', reason: 'toolCalls', endTurn: null}],
    [{kind: 'started', responseId: 'answer', actualModel: structuredClone(model)}, {kind: 'textDelta', text: 'The entry is Alpha.'}, {kind: 'completed', reason: 'stop', endTurn: null}],
  ]);
  const sessions = new AgentSessionService(new SqliteConversationStore(store.sharedAgentConnection(), 'plugin-tool-fixture'));
  const first = await noteStart.startWithFactory(store, sessions, confirmation(f, record), async () => transport);
  assert.equal(first.kind, 'Started');
  if (first.kind !== 'Started') assert.fail('the turn must start');
  assert.equal(await first.owned.task.wait(), 'Completed');
  // The first model request offers the tool as declared, under the package's name.
  assert.deepEqual(must(transport.requests[0]).tools.filter(tool => tool.name === TOOL),
    [{namespace: null, name: TOOL, description: 'Look up one entry by its identifier.', parameters: PARAMETERS}]);
  // The call reached the package once, and its answer is the tool result of the second model request.
  assert.deepEqual(seen.map(call_ => [call_.operation, call_.payload]), [['lookup_entry', {id: 'a'}]]);
  const result = must(transport.requests[1]).messages.find(message => message.kind === 'toolResult');
  assert.ok(result?.kind === 'toolResult');
  assert.equal(result.content.includes('{"entries":[{"id":"a","label":"Alpha"}]}'), true, result.content);
  assert.equal(result.isError, false);
});
