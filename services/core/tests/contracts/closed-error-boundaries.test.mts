import {object as requireJsonObject} from "../original/serde-value.mts";
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {KnowledgeRouteError} from '../../src/ai/knowledge-contracts.mts';
import {native as workflowNative} from '../../src/runtime-plugins/literature-analysis/workflow-failure.mts';
import {host, consumption} from '../../src/agent/note-submission/native-diagnostic.mts';
import {Resource} from '../../src/agent/note-submission/source.mts';

const receipt = {conversationId: '10000000-0000-4000-8000-000000000001', requestId: '10000000-0000-4000-8000-000000000002', resource: Resource.Page('10000000-0000-4000-8000-000000000003')};
const packageKey = 'a'.repeat(64);
function nativeError() {
  const error = NativeHostError.forProfile(NativeProfile.SourceTrace, 'fixture_native', 'safe native failure').package(packageKey);
  error.instanceId = '10000000-0000-4000-8000-000000000004'; error.requestId = '10000000-0000-4000-8000-000000000005';
  error.operationId = receipt.requestId; error.exitCode = 7; error.cleanupError = 'safe cleanup'; return error;
}
function dataError() {
  const error = new PluginDataError('fixture_data', 'safe data failure', packageKey, 'fixture-resource', 1, 'read');
  error.safeCause = 'SQLITE_CONSTRAINT'; error.sqliteCode = 'SQLITE_CONSTRAINT'; error.sqliteExtendedCode = 2067; return error;
}
const nativeConversions: readonly ((cause: unknown) => unknown)[] = [
  cause => KnowledgeRouteError.from(cause),
  cause => workflowNative(cause, 'validation', 'rolledBack'),
  cause => host(receipt, packageKey, cause),
];
function rejectsUnrecognized(conversions: readonly ((cause: unknown) => unknown)[], values: readonly unknown[]) {
  for (const convert of conversions) for (const value of values) {
    let caught = false;
    try {convert(value);} catch (cause) {caught = true; assert.equal(cause, value);}
    assert.equal(caught, true, 'an unexpected thrown value must retain its identity');
  }
}

test('Native conversion entries retain original identity, phase and diagnostic fields', () => {
  const cause = nativeError(), before = new TextDecoder().decode(NativeHostErrorSerde.encode(cause));
  assert.equal(KnowledgeRouteError.from(cause), cause);
  const workflow = workflowNative(cause, 'validation', 'rolledBack'); assert.equal(workflow.code, cause.code); assert.equal(workflow.message, cause.message);
  assert.ok(workflow.nativeFailure); assert.equal(requireJsonObject(workflow.nativeFailure).phase, 'validation'); assert.equal(requireJsonObject(workflow.nativeFailure).outcome, 'rolledBack');
  const note = host(receipt, 'fallback', cause); assert.equal(note.kind, 'Native'); assert.ok(note.diagnostic);
  assert.equal(note.diagnostic.nativeRequestId, cause.requestId); assert.equal(note.diagnostic.requestId, receipt.requestId);
  assert.equal(note.diagnostic.packageKey, packageKey); assert.equal(note.diagnostic.instanceId, cause.instanceId); assert.equal(note.diagnostic.exitCode, 7);
  assert.equal(new TextDecoder().decode(NativeHostErrorSerde.encode(cause)), before);
});

test('unrecognized Native failures propagate unchanged instead of becoming malformed domain errors', () => {
  rejectsUnrecognized(nativeConversions, [null, undefined, 17, 'unexpected', Symbol('unexpected'), new Error('synthetic internal failure'), dataError(), new DataError('Unavailable'), {code: 'fixture_native', message: 'shape alone is not the owner'}]);
});

test('unrecognized data failures and trace consumption failures retain their thrown identities', () => {
  const values = [null, undefined, 'unexpected', new Error('synthetic internal failure'), nativeError(), new DataError('Sql'), {code: 'fixture_data', safeCause: 'shape alone is not the owner'}];
  rejectsUnrecognized([cause => consumption(receipt, packageKey, cause)], values);
});
