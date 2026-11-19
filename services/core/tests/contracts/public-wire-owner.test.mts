import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {join} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue, encodeJsonValue, type JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiCommandErrorSerde, type AiCommandError as AiCommandErrorValue} from '../../src/ai/error.wire.mts';
import {CaptureCommandErrorSerde} from '../../src/ai/knowledge-contracts.wire.mts';
import {AiCommandError} from '../../src/ai/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {EvidenceWriteDiagnosticSerde} from '../../src/runtime-plugins/literature-claims/error.wire.mts';
import {EvidenceWriteDiagnostic} from '../../src/runtime-plugins/literature-claims/error.mts';
import {ConceptFailureSerde} from '../../src/runtime-plugins/literature-concepts/failure.wire.mts';
import {ConceptFailure} from '../../src/runtime-plugins/literature-concepts/failure.mts';
import {ReadingUnitFailureSerde} from '../../src/runtime-plugins/literature-reading-units/failure.wire.mts';
import {ReadingUnitFailure} from '../../src/runtime-plugins/literature-reading-units/failure.mts';
import {ReferenceFailureSerde} from '../../src/runtime-plugins/literature-reference-records/outcome.wire.mts';
import {ReferenceProgress} from '../../src/runtime-plugins/literature-reference-records/outcome.mts';
import {Database} from '../../src/data-interface/database.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {journal} from '../../src/ai/docling-execution/native.mts';

const revision = 9223372036854775807n;
const plain = (value: JsonEncodeValue) => decodeJsonValue(encodeJsonValue(value));
const analysis: AiCommandErrorValue = {code: 'data_operation_outcome_unknown', message: 'safe workflow error',
  details: {AnalysisWorkflow: {phase: 'commit', outcome: 'unknown', operationId: 'original-operation', expectedRevision: revision}}};

test('AI details retain the original enum branch and flatten workflow observations', () => {
  const expected = {code: analysis.code, message: analysis.message, phase: 'commit', outcome: 'unknown', operationId: 'original-operation', expectedRevision: revision};
  assert.deepEqual(decodeJsonValue(AiCommandErrorSerde.encode(analysis)), expected);
  assert.deepEqual(AiCommandError.fromAnalysisWorkflow(expected).toJSON(), expected);
  const empty: AiCommandErrorValue = {code: 'invalid_input', message: 'safe', details: {Native: {nativeFailure: null}}};
  assert.deepEqual(decodeJsonValue(AiCommandErrorSerde.encode(empty)), {code: 'invalid_input', message: 'safe'});
});

test('AI native diagnostics remain flattened without losing exact request provenance', () => {
  const native = NativeHostError.new('source_unavailable', 'safe');
  native.packageKey = 'package'; native.instanceId = 'instance'; native.requestId = 'native-request';
  const value: AiCommandErrorValue = {code: native.code, message: native.message, details: {Native: {nativeFailure: native}}};
  assert.deepEqual(decodeJsonValue(AiCommandErrorSerde.encode(value)), {code: native.code, message: native.message, nativeFailure: plain(native.toJSON())});
});

test('capture errors flatten their actual Knowledge or Technical branch, including i64 revisions', () => {
  assert.deepEqual(decodeJsonValue(CaptureCommandErrorSerde.encode({Technical: {error: analysis, currentRevision: revision}})), {
    code: analysis.code, message: analysis.message, phase: 'commit', outcome: 'unknown', operationId: 'original-operation', expectedRevision: revision, currentRevision: revision,
  });
  assert.deepEqual(decodeJsonValue(CaptureCommandErrorSerde.encode({Knowledge: {code: 'not_found', message: 'safe', currentRevision: null}})), {code: 'not_found', message: 'safe'});
  assert.deepEqual(decodeJsonValue(CaptureCommandErrorSerde.encode({Technical: {error: {...analysis, details: {Native: {nativeFailure: null}}}, currentRevision: null}})), {code: analysis.code, message: analysis.message});
});

test('evidence diagnostics use the original shared mutation outcome alias', () => {
  for (const outcome of ['notStarted', 'statementFailed', 'rolledBack', 'committed', 'unknown'] as const) {
    const value = new EvidenceWriteDiagnostic(); value.outcome = outcome; value.objectId = 'object';
    assert.deepEqual(decodeJsonValue(EvidenceWriteDiagnosticSerde.encode(value)), {phase: 'validation', outcome, objectId: 'object'});
  }
});

test('concept and reading diagnostics retain SDK rejections, revisions and optional semantic phase', () => {
  const concept = new ConceptFailure('validation', {kind: 'domain', diagnostic: 'emptyTerm'});
  concept.currentRevision = revision; concept.semanticPhase = 'termValidation';
  assert.deepEqual(decodeJsonValue(ConceptFailureSerde.encode(concept)), concept.toJSON());
  const reading = new ReadingUnitFailure('validation', {kind: 'domain', diagnostic: 'emptyBody'});
  reading.currentRevision = revision; reading.readingUnitId = 'unit'; reading.outcome = 'unknown';
  assert.deepEqual(decodeJsonValue(ReadingUnitFailureSerde.encode(reading)), reading.toJSON());
  concept.semanticPhase = null;
  assert.deepEqual(decodeJsonValue(ConceptFailureSerde.encode(concept)), concept.toJSON());
});

test('reference failure flattens progress while preserving the SDK rejection and committed identity', () => {
  const progress = new ReferenceProgress('postcommit-read'); progress.outcome = 'committed'; progress.recordId = 'record'; progress.currentRevision = revision;
  const failure = progress.failure({kind: 'domain', diagnostic: 'storedFieldsEncoding'});
  assert.deepEqual(decodeJsonValue(ReferenceFailureSerde.encode(failure)), {phase: 'postcommit-read', outcome: 'committed', recordId: 'record', currentRevision: revision, problem: {kind: 'domain', diagnostic: 'storedFieldsEncoding'}});
  assert.deepEqual(decodeJsonValue(ReferenceFailureSerde.encode(new ReferenceProgress('read').failure({kind: 'missing'}))), {phase: 'read', outcome: 'notStarted', problem: {kind: 'missing'}});
});

async function store(t: TestContext) {
  const root = await realpath(await mkdtemp(join(process.cwd(), '.tmp/wire-owner-')));
  t.after(() => rm(root, {recursive: true, force: true}));
  const db = new sqlite3.Database(':memory:'); t.after(() => db.close());
  const owner = Database.forCompatibilityFixture(db), value = await AppStore.forTestDatabase(owner, join(root, 'objects'));
  return {db, owner, value};
}

test('Docling journal retains its real database guard until the asynchronous operation settles', async t => {
  const f = await store(t), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let acquired = false;
  const pending = journal(f.value, async guard => {assert.equal(guard.raw, f.db); entered.resolve(); await finish.promise; await guard.raw.exec('create table still_owned(value integer)'); return 'original-result';});
  await entered.promise;
  const next = f.owner.lock().then(async guard => {acquired = true; await guard.close();});
  try {await setImmediate(); assert.equal(acquired, false, 'guard must stay owned across the operation await');}
  finally {finish.resolve();}
  assert.equal(await pending, 'original-result'); await next; assert.equal(acquired, true);
  assert.ok(await f.db.get("select name from sqlite_master where name='still_owned'"));
});

test('Docling journal releases its real guard after rejection and preserves the exact cause', async t => {
  const f = await store(t), cause = new Error('original synthetic failure');
  await assert.rejects(() => journal(f.value, async guard => {assert.equal(guard.raw, f.db); await setImmediate(); throw cause;}), value => value === cause);
  await using guard = await f.owner.lock(); assert.equal(guard.raw, f.db); await guard.raw.exec('create table reusable(value integer)');
});
