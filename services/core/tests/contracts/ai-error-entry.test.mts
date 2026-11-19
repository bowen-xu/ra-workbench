import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ModelError} from '@research-assistant/agent-core/model';
import {AiError, AiCommandError} from '../../src/ai/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {KnowledgeError, SemanticIndexError, KnowledgeCommandError, CaptureCommandError, CaptureTechnicalError} from '../../src/ai/knowledge-contracts.mts';
import {SqlRepositoryError} from '../../src/agent/repository/sql-error.mts';
import {providerError} from '../../src/ai/shared-responses.mts';
import {original} from '../../src/runtime-plugins/literature-analysis/workflow-failure.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';

function rejectsSame(convert: (cause: unknown) => unknown, values: readonly unknown[]) {
  for (const value of values) {
    let thrown = false;
    try {convert(value);} catch (cause) {thrown = true; assert.equal(cause, value);}
    assert.equal(thrown, true);
  }
}
const malformed = [null, undefined, 3, 'unexpected', Symbol('unexpected'), {kind: 'Provider', code: 'authentication', message: 'shape alone is not the owner'}];

test('database entry conversions retain the actual original Error and repository domain type', () => {
  const cause = new Error('PRIVATE_SYNTHETIC_SQL');
  assert.equal(AiError.fromDatabase(cause).databaseError, cause);
  assert.equal(KnowledgeError.fromDatabase(cause).databaseError, cause);
  assert.equal(SemanticIndexError.fromDatabase(cause).detail, cause);
  const repository = SqlRepositoryError.sql<string>(cause); assert.equal(repository.kind, 'Sql'); assert.equal(repository.original, cause);
  assert.equal(repository.domainOr('unavailable'), 'unavailable'); assert.equal(SqlRepositoryError.domain('domain').domainOr('unavailable'), 'domain');
  assert.equal(JSON.stringify(AiCommandError.from(AiError.fromDatabase(cause)).toJSON()).includes(cause.message), false);
  for (const convert of [AiError.fromDatabase, KnowledgeError.fromDatabase, SemanticIndexError.fromDatabase, SqlRepositoryError.sql]) rejectsSame(convert, malformed);
});

test('storage entries retain the original StorageError and safe public classification', () => {
  const cause = new StorageError('Database', '', new Error('PRIVATE_SYNTHETIC_SQL'));
  assert.equal(AiError.fromStorage(cause).detail, cause); assert.equal(KnowledgeError.fromStorage(cause).detail, cause);
  assert.equal(SemanticIndexError.fromStorage(cause).detail, cause);
  for (const convert of [AiCommandError.from, KnowledgeCommandError.from]) {
    const wire = convert(cause).toJSON(); assert.equal(wire.code, 'storage_error'); assert.equal(JSON.stringify(wire).includes('PRIVATE_SYNTHETIC_SQL'), false);
  }
  for (const convert of [AiError.fromStorage, KnowledgeError.fromStorage, SemanticIndexError.fromStorage]) rejectsSame(convert, [...malformed, new Error('unexpected'), new AiError('TemporaryUnavailable')]);
});

test('AI command and capture entries preserve Native request identity and exact conflict revision', () => {
  const failure = NativeHostError.new('fixture_native', 'safe failure').package('a'.repeat(64)); failure.requestId = '10000000-0000-4000-8000-000000000001'; failure.currentRevision = 9007199254740993n;
  const error = new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure});
  const wire = AiCommandError.from(error).toJSON(); assert.equal(wire.code, 'fixture_native'); assert.deepEqual(wire.nativeFailure, failure.toJSON());
  assert.deepEqual(CaptureTechnicalError.from(error).toJSON().nativeFailure, failure.toJSON());
  const conflict = new AiError('Knowledge', new KnowledgeError('RevisionConflict', 9007199254740993n));
  assert.equal(CaptureCommandError.from(conflict).toJSON().currentRevision, 9007199254740993n);
});

test('shared provider conversion preserves original model status and its closed provider categories', () => {
  for (const [code, expected] of [['authentication', 'Authentication'], ['rate_limited', 'RateLimited'], ['invalid_request', 'InvalidRequest'], ['timeout', 'Timeout'], ['canceled', 'Canceled'], ['invalid_response', 'InvalidResponse']] as const) {
    assert.equal(providerError(new AiError('Provider', code)).kind, expected);
  }
  const cause = new ModelError('HttpRateLimited', 429), converted = providerError(new AiError('Model', {code: 'rate_limited', cause}));
  assert.equal(converted.kind, 'RateLimited'); assert.equal(converted.modelError, cause); assert.equal(converted.modelError?.status, 429);
});

test('analysis workflow conversion keeps the original SQL outcome and safe diagnostic', () => {
  const cause = Object.assign(new Error('PRIVATE_SYNTHETIC_SQL'), {errno: 5}), wire = original(AiError.fromDatabase(cause), 'source-read', 'rolledBack');
  assert.equal(wire.code, 'storage_error'); const diagnostic = wire.nativeFailure;
  assert.ok(diagnostic !== null && typeof diagnostic === 'object' && 'phase' in diagnostic && 'outcome' in diagnostic);
  assert.equal(diagnostic.phase, 'source-read'); assert.equal(diagnostic.outcome, 'rolledBack');
  assert.equal(JSON.stringify(wire).includes('PRIVATE_SYNTHETIC_SQL'), false);
});

test('AI entry conversions propagate unexpected thrown values without replacing their identities', () => {
  const values = [...malformed, new Error('synthetic internal failure'), NativeHostError.new('fixture', 'safe')];
  for (const convert of [AiCommandError.from, KnowledgeCommandError.from, CaptureCommandError.from, CaptureTechnicalError.from, providerError, (cause: unknown) => original(cause, 'source-read', 'notStarted')]) rejectsSame(convert, values);
});
