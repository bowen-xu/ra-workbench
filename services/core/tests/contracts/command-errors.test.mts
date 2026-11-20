import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeCoreCommandError, projectOwnedError} from '../../src/app/command-errors.mts';
import {commandErrorEncoders, errorOwners} from '../../src/app/commands/errors.mts';
import {originalCommandBindings} from '../../src/app/command-bindings.mts';
import {UnknownCommandError} from '../../src/app/command-arguments.mts';
import {CommandError, ProjectError} from '../../src/project.mts';
import {NotesCommandError, NotesError} from '../../src/notes/error.mts';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {AiError, AiCommandError, AiCommandErrorSerde} from '../../src/ai/error.mts';
import {CaptureTechnicalError, KnowledgeCommandError, KnowledgeError} from '../../src/ai/knowledge-contracts.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic} from '../../src/data-interface/sql-immediate/types.mts';
import {ContextConfigurationFailure} from '../../src/data-interface/sql-immediate/context-configuration.mts';

function text(value: Uint8Array | null): string {assert.ok(value); return Buffer.from(value).toString();}

test('all 528 original commands bind declared errors, with fixed constructor owners', () => {
  assert.deepEqual(Object.keys(commandErrorEncoders), originalCommandBindings.map(binding => binding.name));
  assert.equal(Object.keys(errorOwners).length, 59);
  assert.throws(() => encodeCoreCommandError('toString', 'failure'), UnknownCommandError);
  assert.equal(encodeCoreCommandError('create_project', {code: 'invalid_project', message: 'spoof'}), null);
  assert.equal(encodeCoreCommandError('create_project', new Error('foreign')), null);
});

test('original project and note errors keep fields, optional revisions and exact i64', () => {
  const project = CommandError.from(new ProjectError('EmptyTitle'));
  assert.equal(text(encodeCoreCommandError('create_project', project)), '{"code":"invalid_project","message":"项目名称不能为空"}');
  const note = new NotesCommandError(new NotesError('RevisionConflict', 9223372036854775807n));
  assert.match(text(encodeCoreCommandError('create_note_page', note)), /,"currentRevision":9223372036854775807\}$/u);
  assert.equal(text(encodeCoreCommandError('create_note_page', new NotesCommandError(new NotesError('NotFound')))), '{"code":"not_found","message":"找不到笔记对象"}');
});

test('primitive strings and JSON Value failures retain distinct original contracts', () => {
  assert.equal(text(encodeCoreCommandError('read_dictionary_asset', 'failure')), '"failure"');
  assert.equal(encodeCoreCommandError('read_dictionary_asset', new Error('failure')), null);
  assert.equal(text(encodeCoreCommandError('save_ai_provider_settings', {z: 1, a: {'2': 2n, '10': 10n}})), '{"a":{"10":10,"2":2},"z":1.0}');
  let called = false;
  class Foreign {toJSON() {called = true; return 'private';}}
  assert.throws(() => encodeCoreCommandError('save_ai_provider_settings', new Foreign()));
  assert.equal(called, false);
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  assert.throws(() => projectOwnedError(cycle));
});

test('native AI failures compose the original native serializer without numeric widening', () => {
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'native_failed', 'safe failure').package('synthetic-package');
  native.requestId = 'request'; native.operationId = 'operation'; native.exitCode = -1; native.signal = 9;
  native.currentRevision = 9007199254740993n;
  assert.deepEqual(encodeCoreCommandError('list_runtime_manuscripts', native), NativeHostErrorSerde.encode(native));
  const ai = AiCommandError.from(new AiError('NativeWorkflow', {failure: native}));
  const aiBytes = Buffer.from(AiCommandErrorSerde.encode(ai)).toString();
  assert.ok(aiBytes.endsWith(',"nativeFailure":' + Buffer.from(NativeHostErrorSerde.encode(native)).toString() + '}'));
  assert.match(aiBytes, /"exitCode":-1,"signal":9/u);
  assert.match(aiBytes, /"currentRevision":9007199254740993/u);
  const technical = CaptureTechnicalError.from(new AiError('NativeWorkflow', {failure: native}));
  assert.equal(text(encodeCoreCommandError('capture_concept_usage', technical)), aiBytes.slice(0, -1) + ',"currentRevision":9007199254740993}');
  const knowledge = KnowledgeCommandError.from(new KnowledgeError('RevisionConflict', 9007199254740993n));
  assert.match(text(encodeCoreCommandError('capture_concept_usage', knowledge)), /"currentRevision":9007199254740993\}$/u);
});

test('AI workflow details use original flattened BTreeMap JSON values and native omission', () => {
  const workflow = AiCommandError.fromAnalysisWorkflow({code: 'workflow', message: 'safe', z: 1, a: 9007199254740993n});
  assert.equal(Buffer.from(AiCommandErrorSerde.encode(workflow)).toString(), '{"code":"workflow","message":"safe","a":9007199254740993,"z":1.0}');
  assert.equal(Buffer.from(AiCommandErrorSerde.encode(AiCommandError.from(new AiError('InvalidInput', 'safe')))).toString(), '{"code":"invalid_input","message":"safe"}');
});

test('JSON failures retain key ordering and reject unknown exception serialization', () => {
  assert.equal(text(encodeCoreCommandError('save_ai_provider_settings', {z: 1, '2': 2n, '10': 10n, a: 9007199254740993n})), '{"10":10,"2":2,"a":9007199254740993,"z":1.0}');
  let accessed = false;
  class ForeignFailure extends Error {toJSON() {accessed = true; return {message: 'PRIVATE_SENTINEL'};}}
  assert.throws(() => encodeCoreCommandError('save_ai_provider_settings', new ForeignFailure('PRIVATE_SENTINEL')));
  assert.throws(() => projectOwnedError(new ForeignFailure('PRIVATE_SENTINEL')));
  assert.equal(accessed, false);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic; assert.throws(() => projectOwnedError(cyclic));
});

test('transparent context failures retain original SQL identities and i32 diagnostic codes', () => {
  const operation = '11111111-1111-4111-8111-111111111111';
  const diagnostic = SqlImmediateDiagnostic.forOperation(operation, undefined, 'commit', 'safe_cause').sqlite({code: 'SQLITE_BUSY', errno: 5});
  const storage = new SqlImmediateFailure('Unknown', diagnostic, new Error('private SQL cause'));
  const failure = new ContextConfigurationFailure('Storage', storage);
  assert.equal(text(encodeCoreCommandError('agent_save_context_configuration_proven', failure)), '{"code":"DATA_SQL_COMMIT_UNKNOWN","reason":{"operationId":"' + operation + '","epoch":null,"sqlFence":null,"phase":"commit","sqliteCode":"SQLITE_BUSY","sqliteExtendedCode":5,"safeCause":"safe_cause"}}');
});
