import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {EvidenceMatrixDraftSerde} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {OriginalSqlFailure} from '../../src/data-interface/original-sql-failure.mts';
import {Database} from '../../src/data-interface/database.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {copyDto, requiredValue, object, string, array, record} from '../original/serde-value.mts';
import {withSqlGuard} from '../original/sqlite-guard.mts';
import {draft, cell, statement} from '../original/runtime-plugins/literature-trace/context-metadata-original/matrix-fixture.mts';

async function database(t: TestContext): Promise<Database> {
  const parent = path.resolve('.tmp/stages-3/core-owned-fixture-values/databases');
  await mkdir(parent, {recursive: true});
  const root = await mkdtemp(path.join(parent, 'fixture-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const sql = await openFixtureConnection(path.join(root, 'data.sqlite'));
  await migrate(sql);
  return Database.open(sql, path.join(root, 'log'));
}
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {release = resolve;});
  return {promise, release};
}

test('required original fixture values preserve false, zero, empty text and opaque identity', () => {
  const opaque = F64BitsV1.fromF64(-0);
  for (const value of [false, 0, 0n, '', opaque] as const) assert.equal(requiredValue(value), value);
  assert.equal(requiredValue(opaque).toF64(), -0);
  assert.throws(() => requiredValue(null), /original fixture value required/);
  assert.throws(() => requiredValue(undefined), /original fixture value required/);
});

test('original JSON guards retain exact values and reject incompatible object and text shapes', () => {
  const value = {text: 'Ω🙂', empty: '', integer: 9007199254740993n, nested: {present: false}};
  assert.equal(object(value), value);
  assert.equal(string(object(value).text), 'Ω🙂');
  assert.equal(string(object(value).empty), '');
  assert.equal(object(value).integer, 9007199254740993n);
  assert.deepEqual(object(object(value).nested), {present: false});
  const items = [value, null, 9007199254740993n];
  assert.equal(array(items), items);
  assert.deepEqual(array(items), [value, null, 9007199254740993n]);
  for (const invalid of [null, undefined, [], 0, false, 'text']) assert.throws(() => object(invalid));
  for (const invalid of [null, undefined, [], {}, 0, false]) assert.throws(() => string(invalid));
  for (const invalid of [null, undefined, {}, '', 0, false]) assert.throws(() => array(invalid));
});

test('original fixture reads settle synchronous values and failures before releasing the real SQL guard', {timeout: 30000}, async t => {
  await using owner = await database(t);
  assert.equal(await withSqlGuard(() => owner.lock(), sql => sql.inTransaction), false);
  const original = new Error('synthetic original fixture failure');
  await assert.rejects(withSqlGuard(() => owner.lock(), () => {throw original;}), cause => cause === original);
  await assert.rejects(withSqlGuard(() => owner.lock(), async () => {await setImmediate(); throw original;}), cause => cause === original);
  assert.deepEqual(await withSqlGuard(() => owner.lock(), sql => sql.get('select 7 as value')), {value: 7});
});

test('an awaited original fixture read retains Core admission while another actual SQL read queues', {timeout: 30000}, async t => {
  await using owner = await database(t);
  const entered = gate(), released = gate();
  const first = withSqlGuard(() => owner.lock(), async sql => {
    await sql.exec('create table original_fixture(value text)');
    entered.release(); await released.promise;
    await sql.run('insert into original_fixture values(?)', 'synthetic');
    return 'settled';
  });
  let queued: Promise<unknown> | undefined;
  try {
    await entered.promise;
    let read = false;
    queued = withSqlGuard(() => owner.lock(), async sql => {read = true; return sql.get('select value from original_fixture');});
    await setImmediate(); assert.equal(read, false);
    released.release(); assert.equal(await first, 'settled'); assert.deepEqual(await queued, {value: 'synthetic'});
  } finally {released.release(); await Promise.allSettled([first, ...(queued === undefined ? [] : [queued])]);}
});

test('owned matrix fixture DTOs retain separate arrays, exact revisions and their actual public decoder', () => {
  const first = draft(), second = draft();
  first.id = 'synthetic-owned'; first.expectedRevision = 9007199254740993n; first.paperIds.reverse();
  const dimension = first.dimensions[0]; assert.ok(dimension); dimension.label = 'Edited';
  assert.equal(second.id, null); assert.deepEqual(second.paperIds, ['paper', 'matrix-second']);
  assert.equal(second.dimensions[0]?.label, 'Claims');
  assert.deepEqual(EvidenceMatrixDraftSerde.decode(EvidenceMatrixDraftSerde.encode(first)), first);
  const populated = cell('synthetic-owned'); populated.coverageState = 'populated'; populated.statements.push(statement());
  const changed = copyDto(populated); const selected = changed.statements[0]; assert.ok(selected); selected.evidenceAnchorIds.push('other');
  assert.deepEqual(populated.statements[0]?.evidenceAnchorIds, ['matrix-first-anchor']);
});

test('owned codec copies preserve opaque SDK constructors and exact floating point bits', () => {
  const original: CatalogOutput = {kind: 'duplicateCandidates', items: [{id: 'candidate', leftItemId: 'left', leftTitle: 'Original', rightItemId: 'right', rightTitle: 'Synthetic', reason: 'doi', confidenceBits: F64BitsV1.fromF64(-0)}]};
  const changed = copyDto(original, CatalogOutputSerde);
  assert.equal(changed.kind, 'duplicateCandidates');
  if (changed.kind !== 'duplicateCandidates') assert.fail('wrong copied variant');
  const row = changed.items[0], initial = original.items[0]; assert.ok(row && initial);
  row.leftTitle = 'Edited'; assert.equal(initial.leftTitle, 'Original');
  assert.ok(row.confidenceBits instanceof F64BitsV1); assert.notEqual(row.confidenceBits, initial.confidenceBits);
  assert.equal(row.confidenceBits.asString(), initial.confidenceBits.asString()); assert.ok(Object.is(row.confidenceBits.toF64(), -0));
});


test('raw original failure observations retain identity and the existing private-cause redaction', () => {
  const data = new PluginDataError('synthetic_failure', 'safe original cause', 'package', 'resource', 1, 'execute');
  data.originalSqlFailure = OriginalSqlFailure.capture(new Error('synthetic private persisted cause'));
  const failure = NativeHostError.new('storage_error', 'safe original failure'); failure.dataError = data;
  assert.equal(record(failure), failure); assert.equal(record(failure).dataError, data);
  assert.equal(record(record(failure).dataError), data);
  assert.ok(data.originalSqlFailure.message().includes('synthetic private persisted cause'));
  assert.equal(JSON.stringify(failure.toJSON()).includes('synthetic private persisted cause'), false);
  const opaque = {count: 9007199254740993n, pending: false, text: ''}; assert.equal(record(opaque), opaque);
  for (const invalid of [null, undefined, [], '', 0, false]) assert.throws(() => record(invalid));
});
