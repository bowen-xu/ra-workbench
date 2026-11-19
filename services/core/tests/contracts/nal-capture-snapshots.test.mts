import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {ReadSet} from '../../src/runtime-plugins/literature-nal-bootstrap/readset.mts';
import {CaptureError} from '../../src/runtime-plugins/literature-nal-bootstrap/error.mts';
import {Context, probe} from '../../src/runtime-plugins/literature-nal-bootstrap/capture.mts';
import {read} from '../../src/runtime-plugins/literature-nal-bootstrap/rows.mts';
import {AcceptedDataResource} from '../../src/runtime-plugins/data.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {OriginalSqlFailure} from '../../src/data-interface/original-sql-failure.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {BootstrapProbePreparationV1, BootstrapIdentitiesV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {fixture, text} from './duplicate-read-policies-fixture.mts';

async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
function captured(value: unknown, kind: CaptureError['kind']): CaptureError {assert.ok(value instanceof CaptureError); assert.equal(value.kind, kind); return value;}
async function setup(t: TestContext) {
  const f = await fixture(t); await f.db.exec("CREATE TABLE observed(id TEXT, value TEXT); INSERT INTO observed VALUES('a','one'),('b','two')");
  return {...f, reads: new ReadSet(), resource: f.sql('SELECT value FROM observed WHERE id=?1', ['String'], ['String'])};
}

test('returned rows cannot mutate the private R1 snapshot', async t => {
  const f = await setup(t), rows = await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
  const row = rows.rows[0]; assert.ok(row); Reflect.set(row, '0', text('changed by decoder'));
  await f.reads.recheckIn(f.db);
  f.reads.checkSourceRows('collections', f.resource, [text('a')], {rows: [[text('one')]]});
  assert.throws(() => f.reads.checkSourceRows('collections', f.resource, [text('a')], rows), value => value instanceof CaptureError && value.kind === 'snapshotChanged');
});

test('mutating returned rows cannot conceal a later SQL change', async t => {
  const f = await setup(t), rows = await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
  const row = rows.rows[0]; assert.ok(row); Reflect.set(row, '0', text('changed'));
  await f.db.exec("UPDATE observed SET value='changed' WHERE id='a'");
  captured(await rejected(() => f.reads.recheckIn(f.db)), 'snapshotChanged');
});

test('resource and call arguments are owned snapshots across later caller mutation', async t => {
  const f = await setup(t), args = [text('a')];
  await f.reads.observe(f.db, 'collections', f.resource, args, 'firstRequired', ['String']);
  Reflect.set(args, '0', text('b')); Reflect.set(f.resource.grant(), 'id', 'changed-caller-grant');
  await f.reads.recheckIn(f.db);
});

test('ReadSet clone remains independent when the original gains observations and logical failures', async t => {
  const f = await setup(t); await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
  const copy = f.reads.clone(), reference = f.reads.clone(); assert.notEqual(copy, f.reads); copy.sameCapture(reference);
  f.reads.failLast(new CaptureError('shape', 'later-failure'));
  await copy.requirePhaseIn(f.db, 'collections');
  captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'collections')), 'shape');
  await f.reads.observe(f.db, 'relations', f.resource, [text('b')], 'firstRequired', ['String']);
  copy.sameCapture(reference); assert.throws(() => f.reads.sameCapture(copy), CaptureError);
});

test('captured data errors cannot be mutated by the recipient before failure replay', async t => {
  const f = await setup(t), missing = f.sql('SELECT value FROM observed WHERE 0', ['String']);
  const first = captured(await rejected(() => f.reads.observe(f.db, 'collections', missing, [], 'firstRequired', ['String'])), 'data');
  assert.ok(first.diagnostic instanceof PluginDataError); first.diagnostic.safeCause = 'changed outside the snapshot';
  const replay = captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'collections')), 'data');
  assert.ok(replay.diagnostic instanceof PluginDataError); assert.equal(replay.diagnostic.safeCause, 'query_returned_no_rows');
  assert.notEqual(replay, first); assert.notEqual(replay.diagnostic, first.diagnostic);
});

test('logical failure storage and each replay retain independent boxed causes', async t => {
  const f = await setup(t); await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
  const data = new PluginDataError('fixture_data', 'safe failure', f.key, 'fixture', 1, 'read');
  data.safeCause = 'original'; const logical = new CaptureError('data', data); f.reads.failLast(logical); const copy = f.reads.clone();
  data.safeCause = 'mutated caller';
  const replay = captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'collections')), 'data');
  assert.ok(replay.diagnostic instanceof PluginDataError); assert.equal(replay.diagnostic.safeCause, 'original'); replay.diagnostic.safeCause = 'mutated replay';
  const again = captured(await rejected(() => copy.requirePhaseIn(f.db, 'collections')), 'data');
  assert.ok(again.diagnostic instanceof PluginDataError); assert.equal(again.diagnostic.safeCause, 'original');
  f.reads.sameCapture(copy);
});

test('deferred failure is ignored by global recheck and replayed only at the original reachable phase', async t => {
  const f = await setup(t), missing = f.sql('SELECT value FROM future_table', ['String']);
  await rejected(() => f.reads.observe(f.db, 'relations', missing, [], 'firstRequired', ['String']));
  await f.db.exec("CREATE TABLE future_table(value TEXT); INSERT INTO future_table VALUES('now present')");
  await f.reads.recheckIn(f.db); await f.reads.requirePhaseIn(f.db, 'collections');
  captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'relations')), 'snapshotChanged');
});

test('matching failed probe replays the original failure while an absent new-insert probe is allowed', async t => {
  const f = await setup(t); await rejected(() => f.reads.observe(f.db, 'termLookup', f.resource, [text('absent')], 'firstRequired', ['String']));
  await f.reads.requireProbeIn(f.db, 'termLookup', f.resource, [text('new insert')]);
  captured(await rejected(() => f.reads.requireProbeIn(f.db, 'termLookup', f.resource, [text('absent')])), 'data');
});

test('Context saves cloned logical decode errors while preserving deferred source probes', async t => {
  const f = await setup(t), context = new Context(f.db, f.reads), logical = new CaptureError('shape', 'decoder-shape');
  assert.deepEqual(await context.probe('collections', f.resource, [text('a')], 'firstRequired', ['String'], () => {throw logical;}), {state: 'deferred'});
  const replay = captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'collections')), 'shape');
  assert.notEqual(replay, logical); assert.equal(replay.diagnostic, 'decoder-shape');
});

for (const mode of ['rows', 'capture', 'replay'] as const) test(`unknown ${mode} data boundary exceptions retain identity`, async t => {
  const f = await setup(t), sentinel = Symbol('unknown data boundary'), grant = AcceptedDataResource.prototype.grant;
  if (mode === 'replay') await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
  let calls = 0;
  t.mock.method(AcceptedDataResource.prototype, 'grant', function(this: AcceptedDataResource) {
    if (++calls > (mode === 'replay' ? 0 : 2)) throw sentinel; return grant.call(this);
  });
  const action = mode === 'rows' ? () => read(f.db, f.resource, [text('a')], 'firstRequired', ['String'])
    : mode === 'capture' ? () => f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String'])
    : () => f.reads.recheckIn(f.db);
  assert.equal(await rejected(action), sentinel);
});

for (const cause of [undefined, Symbol('unknown decoder')]) test(`unknown decoder ${String(cause)} is not a deferred ordinary failure`, async t => {
  const f = await setup(t), context = new Context(f.db, f.reads);
  assert.equal(await rejected(() => context.probe('collections', f.resource, [text('a')], 'firstRequired', ['String'], () => {throw cause;})), cause);
  assert.equal(await rejected(() => probe(async () => {throw cause;})), cause);
});

for (const sentinel of [undefined, Symbol('unknown resource')])
  for (const mode of ['rows', 'capture', 'replay'] as const) test(`${mode} ${String(sentinel)} retains its unknown identity`, async t => {
    const f = await setup(t);
    if (mode === 'replay') await f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String']);
    const original = AcceptedDataResource.prototype.grant; let calls = 0;
    t.mock.method(AcceptedDataResource.prototype, 'grant', function(this: AcceptedDataResource) {
      // Fail at prepare's grant check, after the two call-construction reads.
      if (mode === 'replay' || ++calls === 3) throw sentinel;
      return original.call(this);
    });
    const action = mode === 'rows' ? () => read(f.db, f.resource, [text('a')], 'firstRequired', ['String'])
      : mode === 'capture' ? () => f.reads.observe(f.db, 'collections', f.resource, [text('a')], 'firstRequired', ['String'])
        : () => f.reads.recheckIn(f.db);
    assert.equal(await rejected(action), sentinel);
    if (mode === 'capture') f.reads.sameCapture(new ReadSet());
  });

test('configured owner absence is a real observation distinct from no observation', async t => {
  const f = await setup(t); await f.db.exec('CREATE TABLE ai_provider_settings(provider_id TEXT, enabled INTEGER, model_id TEXT, region TEXT)');
  assert.equal(await f.reads.configured(f.db), null); await f.reads.recheckIn(f.db);
  assert.throws(() => f.reads.sameCapture(new ReadSet()), CaptureError); f.reads.clone().sameCapture(f.reads);
});

test('configured owner values are private snapshots across caller edits and actual setting changes', async t => {
  const f = await setup(t); await f.db.exec("CREATE TABLE ai_provider_settings(provider_id TEXT, enabled INTEGER, model_id TEXT, region TEXT); INSERT INTO ai_provider_settings VALUES('qwen-embedding',1,'synthetic-model','cn')");
  const value = await f.reads.configured(f.db); assert.ok(value); Reflect.set(value, 'region', 'caller edit');
  await f.reads.recheckIn(f.db); const copy = f.reads.clone();
  await f.db.exec("UPDATE ai_provider_settings SET region='changed'");
  captured(await rejected(() => copy.recheckIn(f.db)), 'snapshotChanged');
});

test('failed configured owner stays deferred until its reachable phase', async t => {
  const f = await setup(t); captured(await rejected(() => f.reads.configured(f.db)), 'owner');
  await f.reads.recheckIn(f.db); await f.db.exec('CREATE TABLE ai_provider_settings(provider_id TEXT, enabled INTEGER, model_id TEXT, region TEXT)');
  captured(await rejected(() => f.reads.requirePhaseIn(f.db, 'embeddingSettings')), 'snapshotChanged');
});

test('clone chains retain private original SQL text with independent owners and safe public diagnostics', () => {
  const original = OriginalSqlFailure.capture(new Error('synthetic private SQL failure')), originalCopy = original.clone();
  assert.notEqual(originalCopy, original); assert.equal(originalCopy.message(), original.message());
  const data = new PluginDataError('fixture_data', 'safe message', 'package', 'resource', 1, 'read');
  data.originalSqlFailure = original; data.safeCause = 'SQLITE_AUTH'; data.sqliteCode = 'SQLITE_AUTH'; data.sqliteExtendedCode = 23;
  const error = CaptureError.changed(new CaptureError('data', data)), copy = error.clone();
  assert.notEqual(copy, error); assert.ok(typeof copy.diagnostic === 'object' && 'cause' in copy.diagnostic);
  const cause = copy.diagnostic.cause; assert.ok(cause instanceof CaptureError); assert.ok(cause.diagnostic instanceof PluginDataError);
  assert.notEqual(cause.diagnostic, data); assert.notEqual(cause.diagnostic.originalSqlFailure, original);
  assert.equal(cause.diagnostic.originalSqlFailure?.message(), original.message()); assert.equal(copy.sameFailure(error), true);
  data.safeCause = 'changed'; assert.equal(copy.sameFailure(error), false);
  assert.equal(new TextDecoder().decode(encodeJsonValue(copy.toJSON())).includes('synthetic private SQL failure'), false);
  const database = SafeDatabaseError.sql('read', Object.assign(new Error('synthetic private SQL failure'), {errno: 23}));
  const owner = new CaptureError('owner', database).clone(); assert.ok(owner.diagnostic instanceof SafeDatabaseError);
  assert.notEqual(owner.diagnostic, database); assert.notEqual(owner.diagnostic.originalSqlFailure, database.originalSqlFailure);
  assert.equal(owner.diagnostic.originalSqlFailure?.message(), database.originalSqlFailure?.message());
  assert.equal(new TextDecoder().decode(encodeJsonValue(owner.toJSON())).includes('synthetic private SQL failure'), false);
});

const preparation: BootstrapProbePreparationV1 = {concepts: [], termKeys: [], statementCount: 0n, representationRenderVersion: 'fixture-v1', semanticNamespace: 'fixture', semanticSpace: {state: 'skipped'}, earliestUnavailable: null, terminal: null};
const identities: BootstrapIdentitiesV1 = {concepts: [], generationId: null, statementIds: []};
async function sourceTables(t: TestContext) {
  const f = await setup(t);
  await f.db.exec(`CREATE TABLE nal_state(id INTEGER, legacy_imported INTEGER, relation_semantics_version INTEGER, revision INTEGER); INSERT INTO nal_state VALUES(1,1,1,7);
CREATE TABLE concepts(id TEXT,label TEXT,explanation TEXT,revision INTEGER,deleted_at TEXT);
CREATE TABLE nal_concept_kinds(concept_id TEXT,kind TEXT);
CREATE TABLE nal_statements(id TEXT,subject TEXT,predicate TEXT,origin TEXT);
CREATE TABLE nal_annotations(id TEXT,concept_id TEXT,statement_id TEXT,note_page_id TEXT);
CREATE TABLE nal_relation_rules(relation_concept_id TEXT);`);
  return f;
}

test('actual fixed source and probe capture recaptures coherent R0 and rechecks the owned R1 rows', async t => {
  const f = await sourceTables(t), source = await f.merge.bootstrap.captureSource(f.db);
  assert.equal(source.source.rawState.state, 'available');
  await f.db.exec('BEGIN'); const facts = await f.merge.bootstrap.captureProbesIn(f.db, source, preparation, identities);
  assert.deepEqual(facts.facts, {terms: [], generation: {state: 'skipped'}, nextGeneration: {state: 'skipped'}, concepts: []});
  await facts.recheckIn(f.db); await f.db.exec('UPDATE nal_state SET revision=8');
  captured(await rejected(() => facts.recheckIn(f.db)), 'snapshotChanged'); assert.equal(f.db.inTransaction, true);
});

test('changed R0 source is rejected before the derived probes are accepted', async t => {
  const f = await sourceTables(t), source = await f.merge.bootstrap.captureSource(f.db);
  await f.db.exec('UPDATE nal_state SET revision=8');
  captured(await rejected(() => f.merge.bootstrap.captureProbesIn(f.db, source, preparation, identities)), 'snapshotChanged');
});

test('identity slot count still rejects mismatched source bindings', async t => {
  const f = await sourceTables(t), source = await f.merge.bootstrap.captureSource(f.db);
  const error = captured(await rejected(() => f.merge.bootstrap.captureProbesIn(f.db, source, preparation, {...identities, statementIds: ['mismatched']})), 'shape');
  assert.equal(error.diagnostic, 'identity-slot-count');
});
