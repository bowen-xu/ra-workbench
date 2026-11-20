import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeCoreCommandResult} from '../../src/app/command-results.mts';
import {commandResultCodecs} from '../../src/app/commands/results.mts';
import {originalCommandBindings} from '../../src/app/command-bindings.mts';
import {UnknownCommandError} from '../../src/app/command-arguments.mts';
import {StartResponse, StartResponseSerde} from '../../src/agent/submission-response.mts';
import {SqlImmediateDiagnostic, SqlImmediateDiagnosticSerde} from '../../src/data-interface/sql-immediate/types.mts';
import {SaveStatusSerde, ConfigurationEnvironmentSerde, StartStatusSerde, HandoffResolutionSerde} from '../../src/agent/context-session/command-results.mts';
import {CatalogMutationProofDto} from '../../src/agent/catalog-commands.mts';
import {startStatusResponseSerde} from '../../src/agent/writing-start/status.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';

const id = '20000000-0000-4000-8000-000000000001';
const text = (value: Uint8Array): string => Buffer.from(value).toString();

test('all 528 original results have a wire binding in original order, with the original binary exception', () => {
  assert.deepEqual(Object.keys(commandResultCodecs), originalCommandBindings.map(binding => binding.name));
  assert.equal(Object.keys(commandResultCodecs).length, 528);
  assert.deepEqual(Object.entries(commandResultCodecs).filter(([, value]) => value.kind === 'bytes').map(([name]) => name), ['read_runtime_attachment']);
  assert.throws(() => encodeCoreCommandResult('toString', null), UnknownCommandError);
});

test('binary responses copy only the exact view while Vec<u8> stays a JSON array', () => {
  const backing = new Uint8Array([99, 1, 2, 255, 99]);
  const encoded = encodeCoreCommandResult('read_runtime_attachment', backing.subarray(1, 4));
  assert.equal(encoded.kind, 'bytes'); assert.deepEqual(encoded.bytes, new Uint8Array([1, 2, 255]));
  backing.fill(0); assert.deepEqual(encoded.bytes, new Uint8Array([1, 2, 255]));
  const array = encodeCoreCommandResult('read_note_asset', new Uint8Array([0, 128, 255]));
  assert.equal(array.kind, 'json'); assert.equal(text(array.bytes), '[0,128,255]');
  assert.throws(() => encodeCoreCommandResult('read_runtime_attachment', [1, 2, 255]));
});

test('unit and primitive results retain null, boolean and exact integer contracts', () => {
  assert.equal(text(encodeCoreCommandResult('confirm_app_quit', undefined).bytes), 'null');
  assert.equal(text(encodeCoreCommandResult('confirm_app_quit', null).bytes), 'null');
  assert.throws(() => encodeCoreCommandResult('confirm_app_quit', false));
  assert.equal(text(encodeCoreCommandResult('agent_create_history_wait', 4294967295).bytes), '4294967295');
  assert.throws(() => encodeCoreCommandResult('agent_create_history_wait', 4294967296));
});

test('start receipts encode u8 schema version and preserve absent runId and explicit outcome null', () => {
  const result = new StartResponse(id, id, id, null, true, null);
  const expected = `{"schemaVersion":1,"conversationId":"${id}","requestId":"${id}","turnId":"${id}","alreadyStarted":true,"outcome":null}`;
  assert.equal(text(StartResponseSerde.encode(result)), expected);
  for (const type of ['started', 'startedUnobserved', 'startedSettled', 'legacyStartedSettled', 'legacyStartedObserved'] as const) {
    assert.equal(text(StartStatusSerde.encode({type, result})), `{"type":"${type}","result":${expected}}`);
  }
  assert.throws(() => StartResponseSerde.decode(Buffer.from(expected)));
});

test('diagnostic composition retains integer SQLite codes and original safe identity fields', () => {
  const diagnostic = SqlImmediateDiagnostic.forOperation(id, undefined, 'inspect', 'safe_cause').sqlite({code: 'SQLITE_BUSY', errno: 5});
  const expected = `{"operationId":"${id}","epoch":null,"sqlFence":null,"phase":"inspect","sqliteCode":"SQLITE_BUSY","sqliteExtendedCode":5,"safeCause":"safe_cause"}`;
  assert.equal(text(SqlImmediateDiagnosticSerde.encode(diagnostic)), expected);
  assert.equal(text(StartStatusSerde.encode({type: 'unconfirmed', detail: diagnostic})), `{"type":"unconfirmed","detail":${expected}}`);
  const codec = startStatusResponseSerde(defineSerde<{value: bigint}>({kind: 'struct', denyUnknown: false, fields: {value: {shape: {kind: 'u64'}}}}));
  assert.equal(text(codec.encode({schemaVersion: 1, intent: {value: 18446744073709551615n}, status: {type: 'unconfirmed', detail: diagnostic}})), `{"schemaVersion":1,"intent":{"value":18446744073709551615},"status":{"type":"unconfirmed","detail":${expected}}}`);
  assert.equal(text(codec.encode({schemaVersion: 1, intent: {value: 1n}, status: {type: 'notFound'}})), '{"schemaVersion":1,"intent":{"value":1},"status":{"type":"notFound"}}');
});

test('configuration states retain tagged variants, nullable observations and BTreeMap Value fields', () => {
  const proof = new CatalogMutationProofDto(id, id, 'family', id, '18446744073709551615', false);
  const committed = text(SaveStatusSerde.encode({type: 'committed', proof}));
  assert.match(committed, /^\{"type":"committed","proof":\{"schemaVersion":1,/);
  assert.equal(text(SaveStatusSerde.encode({type: 'noSqlReceipt', epoch: id, sqlFence: '0', closed: false})), `{"type":"noSqlReceipt","epoch":"${id}","sqlFence":"0","closed":false}`);
  assert.equal(text(HandoffResolutionSerde.encode({status: 'unconfirmed', proof: null})), '{"status":"unconfirmed","proof":null}');
  const value = ConfigurationEnvironmentSerde.encode({schemaVersion: 1, operationId: id, conversationId: id, epoch: id, sqlFence: '0',
    configuration: {revision: 9007199254740993n, state: {'2': 2n, '10': 10n}}});
  assert.match(text(value), /"configuration":\{"revision":9007199254740993,"state":\{"10":10,"2":2}}}$/);
});

test('existing finite output codecs are selected for optional unions and inline runtime types', () => {
  assert.equal(text(encodeCoreCommandResult('agent_find_writing_proposal_application', null).bytes), 'null');
  assert.equal(text(encodeCoreCommandResult('agent_read_writing_queued_compaction', null).bytes), 'null');
  const value = encodeCoreCommandResult('forward_runtime_manuscript_synctex', [{page: 1, x: 1, y: -0, width: 2, height: 3}]);
  assert.equal(text(value.bytes), '[{"page":1,"x":1.0,"y":-0.0,"width":2.0,"height":3.0}]');
  assert.equal(text(encodeCoreCommandResult('system_documents_pending', [{id: 'request', conversationId: 'conversation', documentId: 'document', name: 'name', path: 'path', before: 'before', after: 'after'}]).bytes), '[{"id":"request","conversationId":"conversation","documentId":"document","name":"name","path":"path","before":"before","after":"after"}]');
});
