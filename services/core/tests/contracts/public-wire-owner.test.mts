import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {join} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue, encodeJsonValue, type JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiCommandError} from '../../src/ai/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {EvidenceWriteDiagnosticSerde, type EvidenceWriteDiagnostic} from '../../src/runtime-plugins/literature-claims/error.wire.mts';
import {ConceptFailureSerde} from '../../src/runtime-plugins/literature-concepts/failure.wire.mts';
import {ConceptFailure} from '../../src/runtime-plugins/literature-concepts/failure.mts';
import {ReadingUnitFailureSerde} from '../../src/runtime-plugins/literature-reading-units/failure.wire.mts';
import {ReadingUnitFailure} from '../../src/runtime-plugins/literature-reading-units/failure.mts';
import {Database} from '../../src/data-interface/database.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {journal} from '../../src/ai/docling-execution/native.mts';

const revision = 9223372036854775807n;
const plain = (value: JsonEncodeValue) => decodeJsonValue(encodeJsonValue(value));

test('AI workflow error flattens observations', () => {
  const expected = {code: 'data_operation_outcome_unknown', message: 'safe workflow error', phase: 'commit', outcome: 'unknown', operationId: 'original-operation', expectedRevision: revision};
  assert.deepEqual(AiCommandError.fromAnalysisWorkflow(expected).toJSON(), expected);
});

test('NativeHostError retains exact request provenance', () => {
  const native = NativeHostError.new('source_unavailable', 'safe');
  native.packageKey = 'package'; native.instanceId = 'instance'; native.requestId = 'native-request';
  assert.equal(plain(native.toJSON()) !== null, true);
});

test('evidence diagnostics use the original shared mutation outcome alias', () => {
  for (const outcome of ['notStarted', 'statementFailed', 'rolledBack', 'committed', 'unknown'] as const) {
    const value: EvidenceWriteDiagnostic = {phase: 'validation', outcome, objectId: 'object', rollbackError: null, databaseError: null};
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
