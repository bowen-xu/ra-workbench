import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture, fullPlan} from './metadata-duplicate-fixture.mts';
import {apply, current} from '../../src/runtime-plugins/literature-metadata/execute.mts';
import {MetadataFailure} from '../../src/runtime-plugins/literature-metadata/outcome.mts';
import {MetadataFailureSerde} from '../../src/runtime-plugins/literature-metadata/outcome.wire.mts';
import {executeDecision} from '../../src/runtime-plugins/literature-duplicates/execute.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {OriginalSqlFailure} from '../../src/data-interface/original-sql-failure.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeHost} from '../../src/runtime-plugins/native/transport.mts';
import * as errors from '../../src/runtime-plugins/literature-trace/service/metadata/errors.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {MetadataPreparationV1} from '@research-assistant/workbench-backend-sdk/metadata';

const decision = {candidateId: 'candidate', decision: 'dismiss'};
const reject: MetadataPreparationV1 = {kind: 'reject', plan: {input: {candidateId: 'candidate', importResultId: 'result'}, zeroAffected: {kind: 'notFound'}}};
const json = (error: NativeHostError) => new TextDecoder().decode(NativeHostErrorSerde.encode(error));
async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
function metadata(value: unknown): MetadataFailure {assert.ok(value instanceof MetadataFailure); return value;}
function native(value: unknown): NativeHostError {assert.ok(value instanceof NativeHostError); return value;}

test('full metadata apply executes actual catalog save, both commits and final capture', async t => {
  const f = await fixture(t), statements: string[] = [], exec = f.db.exec.bind(f.db);
  t.mock.method(f.db, 'exec', async (sql: string) => {statements.push(sql); return exec(sql);});
  const result = await f.run(fullPlan()); assert.equal(result.kind, 'item'); assert.ok(result.kind === 'item'); assert.equal(result.value.itemId, 'item');
  assert.deepEqual(statements, ['BEGIN DEFERRED', 'COMMIT', 'BEGIN DEFERRED', 'COMMIT']);
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, 'applied');
  assert.equal((await f.db.get("SELECT source_kind FROM metadata_provenance WHERE item_id='item' AND field_name='title'"))?.source_kind, 'doi');
  assert.equal((await f.db.get("SELECT state FROM import_results WHERE id='result'"))?.state, 'imported');
  assert.equal((await f.db.get("SELECT state FROM import_jobs WHERE id='job'"))?.state, 'completed');
  assert.equal((await f.db.get("SELECT item_id FROM literature_search WHERE literature_search MATCH 'synthetic'"))?.item_id, 'item');
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

test('second metadata transaction failure retains the committed first save and original safe SQL cause', async t => {
  const f = await fixture(t); await f.db.exec("CREATE TRIGGER fail_candidate BEFORE UPDATE ON metadata_candidates BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_SECOND'); END;");
  const failure = metadata(await rejected(() => f.run(fullPlan())));
  assert.equal(failure.phase, 'candidate-applied'); assert.deepEqual(failure.outcome, {state: 'rolledBack'});
  assert.deepEqual(failure.firstSave, {status: 'committed', itemId: 'item'}); assert.equal(failure.itemId, 'item');
  assert.equal((await f.db.get("SELECT title FROM bibliographic_items WHERE id='item'"))?.title, 'Synthetic paper');
  assert.equal((await f.db.get("SELECT source_kind FROM metadata_provenance WHERE item_id='item'"))?.source_kind, 'user');
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, 'pending');
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
  const body = json(failure.native()); assert.equal(body.includes('PRIVATE_SYNTHETIC_SECOND'), false);
  assert.equal(body.includes('"resourceVersion":1,'), true); assert.equal(body.includes('"resourceVersion":1.0'), false);
  assert.equal(body.includes('"sqliteExtendedCode":1811'), true); assert.equal(body.includes('"sqliteExtendedCode":1811.0'), false);
  assert.equal(body.includes('"firstSave":{"status":"committed","itemId":"item"}'), true);
});

test('rejected full-save validation still probes the original transaction before reporting rolled back', async t => {
  const f = await fixture(t), p = fullPlan(), statements: string[] = [], exec = f.db.exec.bind(f.db);
  const preparation = {...p, plan: {...p.plan, save: {kind: 'rejected', reason: {kind: 'emptyTitle'}} as const}};
  t.mock.method(f.db, 'exec', async (sql: string) => {statements.push(sql); return exec(sql);});
  const failure = metadata(await rejected(() => f.run(preparation)));
  assert.deepEqual(statements, ['BEGIN DEFERRED', 'ROLLBACK']); assert.equal(failure.phase, 'first-save-validation');
  assert.deepEqual(failure.firstSave, {status: 'rolledBack'}); assert.deepEqual(failure.outcome, {state: 'rolledBack'});
  const bytes = encodeJsonValue(failure.toJSON()); assert.deepEqual(MetadataFailureSerde.encode(MetadataFailureSerde.decode(bytes)), bytes);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM bibliographic_items'))?.n, 0n);
});

test('first catalog capture failure after real commit retains firstSave committed and does not dispatch second phase', async t => {
  const f = await fixture(t), cause = new PluginDataError('fixture_capture_failure', 'safe capture failure', f.key, 'fixture.capture', 1, 'read');
  t.mock.method(f.catalogReads.main, 'read', async () => {throw cause;});
  const failure = metadata(await rejected(() => f.run(fullPlan()))); assert.equal(failure.phase, 'first-save');
  assert.deepEqual(failure.outcome, {state: 'committed'}); assert.deepEqual(failure.firstSave, {status: 'committed', itemId: 'item'});
  assert.ok(failure.problem.kind === 'data'); assert.equal(failure.problem.diagnostic, cause);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM bibliographic_items'))?.n, 1n);
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, 'pending');
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

for (const phase of [1, 2]) for (const effect of ['deny', 'ignore'] as const) test(`actual ${effect} metadata commit ${phase} retains separate first-save and phase outcomes`, async t => {
  const f = await fixture(t), exec = f.db.exec.bind(f.db); let commits = 0;
  t.mock.method(f.db, 'exec', async (sql: string) => {if (sql === 'COMMIT' && ++commits === phase) f.db.authorizer({default: 'allow', [effect]: [{action: sqlite3.TRANSACTION, arg1: 'COMMIT'}]}); return exec(sql);});
  const failure = metadata(await rejected(() => f.run(fullPlan()))), unknown = effect === 'ignore';
  assert.equal(failure.outcome.state, unknown ? 'unknown' : 'rolledBack');
  assert.deepEqual(failure.firstSave, phase === 2 ? {status: 'committed', itemId: 'item'} : {status: unknown ? 'unknown' : 'rolledBack'});
  assert.equal(f.db.inTransaction, unknown); assert.equal(f.recoveries(), unknown ? 1 : 0);
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, phase === 2 && unknown ? 'applied' : 'pending');
});

test('metadata reject preserves all three autocommit statement effects', async t => {
  const f = await fixture(t); assert.deepEqual(await f.run(reject), {kind: 'done'});
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, 'rejected');
  assert.equal((await f.db.get("SELECT state FROM import_results WHERE id='result'"))?.state, 'cancelled');
  assert.equal((await f.db.get("SELECT cancellation_requested FROM import_jobs WHERE id='job'"))?.cancellation_requested, 1n);
  assert.equal(f.recoveries(), 0);
});

test('later reject failure retains the already committed earlier statement and bounded completedStatements', async t => {
  const f = await fixture(t); await f.db.exec("CREATE TRIGGER fail_result BEFORE UPDATE ON import_results BEGIN SELECT RAISE(FAIL,'PRIVATE_SYNTHETIC_REJECT'); END;");
  const failure = metadata(await rejected(() => f.run(reject))); assert.equal(failure.phase, 'result-cancelled');
  assert.deepEqual(failure.outcome, {state: 'statementFailed'}); assert.deepEqual(failure.completedStatements, ['candidate-rejected']);
  assert.equal((await f.db.get("SELECT state FROM metadata_candidates WHERE id='candidate'"))?.state, 'rejected');
  assert.equal((await f.db.get("SELECT state FROM import_jobs WHERE id='job'"))?.state, 'pending');
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

test('duplicate decision returns exact affected count including zero without adding a receipt policy', async t => {
  const f = await fixture(t); assert.equal(await executeDecision(f.guard, f.duplicates, decision), 1n);
  assert.equal(await executeDecision(f.guard, f.duplicates, decision), 0n); assert.equal(f.recoveries(), 0);
});

test('actual duplicate RAISE(FAIL) keeps committed trigger effects without rollback or recovery fence', async t => {
  const f = await fixture(t); await f.db.exec("CREATE TABLE observed(value TEXT); CREATE TRIGGER fail_decision BEFORE UPDATE ON duplicate_candidates BEGIN INSERT INTO observed VALUES('original effect'); SELECT RAISE(FAIL,'PRIVATE_SYNTHETIC_DECISION'); END;");
  const error = native(await rejected(() => executeDecision(f.guard, f.duplicates, decision)));
  assert.deepEqual(error.duplicateSql, {state: 'failed', observedAutocommit: true});
  assert.equal((await f.db.get('SELECT count(*) AS n FROM observed'))?.n, 1n); assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
  const body = json(error); assert.equal(body.includes('PRIVATE_SYNTHETIC_DECISION'), false);
  assert.equal(body.includes('"resourceVersion":1,'), true); assert.equal(body.includes('"sqliteExtendedCode":1811.0'), false);
});

test('actual duplicate prepare failure is not dispatched and does not add a recovery fence', async t => {
  const f = await fixture(t); await f.db.exec('DROP TABLE duplicate_candidates');
  const error = native(await rejected(() => executeDecision(f.guard, f.duplicates, decision)));
  assert.deepEqual(error.duplicateSql, {state: 'notDispatched'}); assert.equal(f.recoveries(), 0); assert.equal(f.db.inTransaction, false);
});

test('duplicate admission refuses an existing transaction before dispatch and preserves its owner', async t => {
  const f = await fixture(t); let calls = 0; t.mock.method(f.duplicates, 'decide', async () => {calls++; return 1n;});
  await f.db.exec('BEGIN'); const error = native(await rejected(() => executeDecision(f.guard, f.duplicates, decision)));
  assert.deepEqual(error.duplicateSql, {state: 'notDispatched'}); assert.equal(calls, 0); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
});

test('a returned duplicate statement that leaves a physical transaction open remains an unknown observation', async t => {
  const f = await fixture(t), decide = f.duplicates.decide.bind(f.duplicates);
  t.mock.method(f.duplicates, 'decide', async (db: Parameters<typeof decide>[0], input: Parameters<typeof decide>[1]) => {await db.exec('BEGIN'); return decide(db, input);});
  const error = native(await rejected(() => executeDecision(f.guard, f.duplicates, decision)));
  assert.deepEqual(error.duplicateSql, {state: 'returned', affectedRows: 1n, observedAutocommit: false});
  assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
});

for (const value of [undefined, Symbol('original metadata unwind'), new Error('synthetic task unwind')]) {
  test(`current capture ${String(value)} retains its exact unknown identity`, async t => {
    const f = await fixture(t); t.mock.method(f.catalogReads.main, 'read', async () => {throw value;});
    assert.equal(await rejected(() => current(f.db, f.catalogReads, 'item', {state: 'committed'})), value);
  });
  test(`duplicate ${String(value)} propagates to the original guard recovery boundary`, async t => {
    const f = await fixture(t); t.mock.method(f.duplicates, 'decide', async () => {throw value;});
    assert.equal(await rejected(() => executeDecision(f.guard, f.duplicates, decision)), value); assert.equal(f.recoveries(), 1);
  });
  test(`metadata second-phase ${String(value)} retains first-commit data and unsettled second transaction`, async t => {
    const f = await fixture(t); t.mock.method(f.metadata.resource('candidate-applied'), 'grant', () => {throw value;});
    assert.equal(await rejected(() => f.run(fullPlan())), value); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get("SELECT title FROM bibliographic_items WHERE id='item'"))?.title, 'Synthetic paper');
  });
  test(`metadata owner and bind preserve unknown ${String(value)}`, () => {
    const host: unknown = Object.create(NativeHost.prototype); assert.ok(host instanceof NativeHost);
    Object.defineProperties(host, {instanceId: {value: 'instance'}, lastRequestId: {value: 'request'}});
    assert.throws(() => errors.owner(value), cause => cause === value); assert.throws(() => errors.bind(host, value), cause => cause === value);
  });
}

test('metadata derived clone deeply owns its data, rollback, first save and completed statements', () => {
  const data = new PluginDataError('fixture', 'safe failure', 'package', 'resource', 1, 'execute'); data.safeCause = 'SQLITE_AUTH'; data.originalSqlFailure = OriginalSqlFailure.capture(new Error('PRIVATE_SYNTHETIC_SQL'));
  const original = new MetadataFailure('phase', {kind: 'data', diagnostic: data}, {state: 'statementReturned', affectedRows: 18446744073709551615n});
  original.firstSave = {status: 'committed', itemId: 'item'}; original.itemId = 'item'; original.completedStatements = ['one']; original.rollbackError = SafeDatabaseError.sql('rollback', new Error('PRIVATE_SYNTHETIC_ROLLBACK'));
  const copy = original.clone(); assert.notEqual(copy.problem, original.problem); assert.ok(copy.problem.kind === 'data'); assert.notEqual(copy.problem.diagnostic, data);
  assert.notEqual(copy.problem.diagnostic.originalSqlFailure, data.originalSqlFailure); assert.notEqual(copy.firstSave, original.firstSave); assert.notEqual(copy.rollbackError, original.rollbackError);
  assert.notEqual(copy.rollbackError?.originalSqlFailure, original.rollbackError.originalSqlFailure); assert.notEqual(copy.outcome, original.outcome);
  copy.completedStatements.push('two'); copy.problem.diagnostic.safeCause = 'SQLITE_BUSY'; assert.deepEqual(original.completedStatements, ['one']); assert.equal(data.safeCause, 'SQLITE_AUTH');
  const body = new TextDecoder().decode(encodeJsonValue(copy.toJSON())); assert.equal(body.includes('18446744073709551615'), true); assert.equal(body.includes('PRIVATE_SYNTHETIC'), false);
});

test('Native metadata retains the actual PluginDataError owner and its exact integer codec', () => {
  const data = new PluginDataError('fixture', 'safe resource failure', 'package', 'resource', 1, 'read');
  data.safeCause = 'SQLITE_AUTH'; data.sqliteExtendedCode = 23; data.originalSqlFailure = OriginalSqlFailure.capture(new Error('PRIVATE_SYNTHETIC_DATA'));
  const error = new MetadataFailure('read', {kind: 'data', diagnostic: data}, {state: 'notStarted'}).native();
  assert.equal(error.dataError, data); assert.ok(error.dataError instanceof PluginDataError);
  assert.equal(error.dataError.originalSqlFailure, data.originalSqlFailure);
  const before = json(error); assert.equal(before.includes('PRIVATE_SYNTHETIC_DATA'), false); assert.equal(before.includes('"sqliteExtendedCode":23.0'), false);
  data.safeCause = 'SQLITE_BUSY'; const after = json(error); assert.equal(after.includes('SQLITE_BUSY'), true); assert.equal(after.includes('"resourceVersion":1.0'), false);
});

for (const kind of ['unsupportedType', 'emptyTitle', 'invalidFields', 'notFound'] as const) test(`metadata ${kind} uses the original SDK rejection codec`, () => {
  const rejection = kind === 'unsupportedType' ? {kind, itemType: 'synthetic'} : kind === 'invalidFields' ? {kind, reason: 'synthetic'} : {kind};
  const failure = new MetadataFailure('validation', {kind: 'domain', diagnostic: rejection}, {state: 'notStarted'});
  const encoded = encodeJsonValue(failure.toJSON()); assert.deepEqual(MetadataFailureSerde.encode(MetadataFailureSerde.decode(encoded)), encoded);
  assert.equal(new TextDecoder().decode(encoded).includes('"rollbackError"'), false); assert.equal(new TextDecoder().decode(encoded).includes('"firstSave"'), false);
  const copy = failure.clone(); assert.deepEqual(copy.toJSON(), failure.toJSON()); assert.notEqual(copy.problem, failure.problem);
});

for (const kind of ['Unavailable', 'Pair', 'Sql', 'Log', 'Admission'] as const) test(`metadata DataError ${kind} retains original owner diagnostics`, () => {
  const value = new DataError(kind, 'PRIVATE_SYNTHETIC_DETAIL', new Error('PRIVATE_SYNTHETIC_CAUSE')), error = errors.owner(value);
  assert.equal(error.code, 'storage_error'); assert.equal(error.literatureMetadata?.phase, 'owner'); assert.deepEqual(error.literatureMetadata?.outcome, {state: 'notStarted'});
  assert.equal(json(error).includes('PRIVATE_SYNTHETIC'), false);
});
