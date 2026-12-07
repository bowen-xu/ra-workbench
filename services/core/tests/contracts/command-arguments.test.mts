import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeCommandArguments, isCommandName, UnknownCommandError} from '../../src/app/command-arguments.mts';
import {commandArgumentCodecs} from '../../src/app/commands/arguments.mts';
import {originalCommandBindings} from '../../src/app/command-bindings.mts';
import {ContextConfigurationIntent} from '../../src/data-interface/sql-immediate/context-configuration.mts';
import {PrepareRequest} from '../../src/ai/paper-reading-contracts.mts';
import {ListRequest} from '../../src/agent/catalog-commands.mts';

const bytes = (text: string): Uint8Array => Buffer.from(text);
const id = '20000000-0000-4000-8000-000000000001';

test('all 524 retained command names and wire parameter names retain their frozen source order', async () => {
  const inventory = JSON.parse(await readFile(new URL('../../src/app/commands/arguments.sources.json', import.meta.url), 'utf8')) as {
    sourceCommit: string; commands: {name: string; source: {file: string; line: number; sha256: string; params: {name: string; type: string}[]}}[];
  };
  assert.equal(inventory.sourceCommit, 'c54f79601cc6bd5fb778b939535a4ef95dd32d70');
  const names = Object.keys(commandArgumentCodecs);
  assert.equal(names.length, 524);
  // The runtime plugin operations left the renderer bindings; they stay in the
  // frozen argument table and are reached only through `request_plugin_operation`.
  const bound: readonly string[] = originalCommandBindings.map(binding => binding.name);
  assert.equal(bound.includes('list_runtime_manuscripts'), false);
  assert.equal(bound.includes('list_runtime_literature'), false);
  for (const binding of originalCommandBindings) assert.ok(isCommandName(binding.name));
  assert.deepEqual(names, inventory.commands.map(command => command.name));
  for (const command of inventory.commands) {
    assert.ok(isCommandName(command.name));
    assert.match(command.source.sha256, /^[a-f0-9]{64}$/);
    assert.ok(command.source.line > 0);
    const shape = commandArgumentCodecs[command.name].shape;
    if (shape.kind !== 'struct') throw new Error('command arguments must be named');
    const wire = command.source.params.filter(param => !/^(?:(?:tauri::)?(?:State|TauriState|Store|Service)<|(?:tauri::)?(?:AppHandle|Webview)(?:<|$))/.test(param.type));
    assert.deepEqual(Object.keys(shape.fields), wire.map(param => param.name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())), command.name);
  }
});

test('missing required parameters fail across the full table while absent Option parameters become None', () => {
  for (const name of Object.keys(commandArgumentCodecs)) {
    assert.ok(isCommandName(name));
    const shape = commandArgumentCodecs[name].shape;
    if (shape.kind !== 'struct') throw new Error('command arguments must be named');
    const fields = Object.values(shape.fields);
    if (fields.some(field => field.shape.kind !== 'option')) {
      assert.throws(() => decodeCommandArguments(name, bytes('{}')), name);
    } else {
      const expected = Object.fromEntries(Object.keys(shape.fields).map(key => [key, null]));
      for (const payload of ['{}', 'null', '[]', 'false', '1', '"ignored"']) {
        assert.deepEqual(decodeCommandArguments(name, bytes(payload)), expected, name);
      }
    }
  }
});

test('only registered command names pass lookup, including prototype property attempts', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'missing', '../project.mts']) assert.equal(isCommandName(name), false);
  // The runtime check still applies to callers that bypass the TypeScript signature.
  const unsafeCall = decodeCommandArguments as (name: string, payload: Uint8Array) => unknown;
  assert.throws(() => unsafeCall('toString', bytes('{}')), UnknownCommandError);
});

test('host arguments are absent from decoded values and unknown top-level arguments are ignored', () => {
  assert.deepEqual(decodeCommandArguments('agent_create_history_wait', bytes('{"webview":{"resources":{}},"store":"fake","service":"fake"}')), {});
  assert.deepEqual(decodeCommandArguments('agent_cancel_history_wait', bytes('{"resourceId":2,"webview":"fake"}')), {resourceId: 2});
  assert.throws(() => decodeCommandArguments('agent_cancel_history_wait', bytes('{"resource_id":2}')));
});

test('Tauri Value parsing keeps duplicate keys last-wins before typed argument decoding', () => {
  assert.deepEqual(decodeCommandArguments('agent_cancel_history_wait', bytes('{"resourceId":1,"resourceId":2}')), {resourceId: 2});
  assert.deepEqual(decodeCommandArguments('agent_scan_skill_import', bytes('{"source":{"kind":"local","directory":"old","directory":"new"}}')), {source: {kind: 'local', directory: 'new'}});
  assert.throws(() => decodeCommandArguments('agent_scan_skill_import', bytes('{"source":{"kind":"local","directory":"new","extra":true}}')));
});

test('ResourceId uses the original u32 contract and rejects floats even when integral', () => {
  assert.deepEqual(decodeCommandArguments('agent_cancel_history_wait', bytes('{"resourceId":4294967295}')), {resourceId: 4294967295});
  for (const value of ['4294967296', '-1', '1.0', '1e0', '"1"', 'null']) {
    assert.throws(() => decodeCommandArguments('agent_cancel_history_wait', bytes(`{"resourceId":${value}}`)));
  }
});

test('optional enum arguments keep all original variants and missing/null semantics', () => {
  // Use the original signature's argument names, independently of TS local variable names.
  const head = '"packageKey":"package","retryErrors":false';
  for (const scope of ['active', 'archived', 'live']) {
    assert.equal(decodeCommandArguments('prepare_runtime_writing_note_catalog', bytes(`{${head},"scope":"${scope}"}`)).scope, scope);
  }
  assert.equal(decodeCommandArguments('prepare_runtime_writing_note_catalog', bytes(`{${head}}`)).scope, null);
  assert.throws(() => decodeCommandArguments('prepare_runtime_writing_note_catalog', bytes(`{${head},"scope":"other"}`)));
});

test('nullable u16 limits retain their upper bound', () => {
  const head = `"parentConversationId":"${id}"`;
  assert.equal(decodeCommandArguments('agent_list_child_tasks', bytes(`{${head}}`)).limit, null);
  assert.equal(decodeCommandArguments('agent_list_child_tasks', bytes(`{${head},"limit":65535}`)).limit, 65535);
  assert.throws(() => decodeCommandArguments('agent_list_child_tasks', bytes(`{${head},"limit":65536}`)));
});

test('signed integers and float arguments preserve original JSON number categories', () => {
  assert.equal(decodeCommandArguments('structured_get_resource_version', bytes('{"resourceId":"resource","revision":9223372036854775807}')).revision, 9223372036854775807n);
  assert.throws(() => decodeCommandArguments('structured_get_resource_version', bytes('{"resourceId":"resource","revision":1.0}')));
  const result = decodeCommandArguments('inverse_runtime_manuscript_synctex', bytes('{"packageKey":"package","runId":"run","page":1,"x":1,"y":-0.0}'));
  assert.equal(result.x, 1);
  assert.ok(Object.is(result.y, -0));
});

test('byte-vector command arguments reconstruct Uint8Array without accepting float bytes', () => {
  const head = '"packageKey":"package","manuscriptId":"manuscript","displayName":"asset","mimeType":"image/png"';
  const result = decodeCommandArguments('import_runtime_writing_note_asset', bytes(`{${head},"bytes":[0,128,255]}`));
  assert.deepEqual(result.bytes, new Uint8Array([0,128,255]));
  assert.throws(() => decodeCommandArguments('import_runtime_writing_note_asset', bytes(`{${head},"bytes":[1.0]}`)));
});

test('original request methods and exact nested integers survive the common command boundary', () => {
  const prepared = decodeCommandArguments('agent_prepare_paper_context', bytes('{"request":{"paperId":"paper","attachmentIds":[]}}'));
  assert.ok(prepared.request instanceof PrepareRequest);
  assert.doesNotThrow(() => prepared.request.validate());
  const configuration = decodeCommandArguments('agent_save_context_configuration_proven', bytes(`{"request":{"operationId":"${id}","conversationId":"${id}","expectedEpoch":"${id}","expectedRevision":2,"state":null}}`));
  assert.ok(configuration.request instanceof ContextConfigurationIntent);
  assert.equal(configuration.request.expectedRevision, 2n);
  const catalog = decodeCommandArguments('agent_list_conversations', bytes('{"request":{"archived":false,"limit":20}}'));
  assert.ok(catalog.request instanceof ListRequest);
  assert.equal(catalog.request.query().limit, 20);
  const commit = decodeCommandArguments('hbs_commit_document', bytes('{"kind":"text","resourceId":"resource","request":{"id":"request","expectedVersion":9007199254740993,"saved":{"version":18446744073709551615},"baseline":null}}'));
  assert.equal(commit.request.expectedVersion, 9007199254740993n);
  assert.deepEqual(commit.request.saved, {version: 18446744073709551615n});
});
