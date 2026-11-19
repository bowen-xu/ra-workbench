import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture} from './nal-merge-import-fixture.mts';
import {DatabaseGuard} from '../../src/data-interface/database.mts';
import {Execution, apply, executeIn, loadLinkAnnotationsIn, loadMutationStateIn} from '../../src/runtime-plugins/literature-nal-bootstrap/execute.mts';
import {BootstrapFailure, BootstrapProblem} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {BootstrapFailureSerde} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.wire.mts';
import {CaptureError} from '../../src/runtime-plugins/literature-nal-bootstrap/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {KnowledgeTermSerde} from '@research-assistant/workbench-backend-sdk/knowledge-snapshot';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {BootstrapInputV1Serde, BootstrapPreparationV1Serde, type BootstrapInputV1, type BootstrapPreparationV1, type BootstrapProbePreparationV1, type BootstrapIdentitiesV1, type ConceptIdentitySlotsV1, type PreparedConceptV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';

const key = {kind: 'collection', sourceId: 'source'} as const;
const slots: ConceptIdentitySlotsV1 = {key, termId: 'term', termRevisionId: 'term-revision', conceptId: 'concept', conceptRevisionId: 'concept-revision', representationId: 'representation', recordId: 'record', jobId: 'job'};
const prepared: PreparedConceptV1 = {key, term: {state: 'available', value: {kind: 'create', id: slots.termId, text: 'Concept', normalizedText: 'concept', language: '', revisionId: slots.termRevisionId}}, conceptId: slots.conceptId, conceptRevisionId: slots.conceptRevisionId, nameChecks: [{candidate: 'Concept', exists: false}], details: {state: 'available', value: {label: 'Concept', explanation: 'fixture explanation', disambiguation: '', domain: '', tradition: '', period: '', rejection: null, available: true}}, representation: {state: 'available', value: {id: slots.representationId, existing: false, renderedText: 'finite Native render fixture', inputSha256: 'a'.repeat(64), renderVersion: 'concept-identity-v1', language: ''}}, semanticGeneration: {state: 'skipped'}, semanticQueue: {state: 'available', value: null}};
async function setup(t: TestContext, rich = false) {
  const f = await fixture(t);
  if (rich) await f.db.exec("INSERT INTO collections VALUES('source','Concept','fixture explanation',NULL)");
  const probes: BootstrapProbePreparationV1 = {concepts: rich ? [{key, label: 'Concept', explanation: 'fixture explanation', term: {kind: 'prepared', trimmedText: 'Concept', normalizedText: 'concept', language: ''}}] : [], termKeys: rich ? [{normalizedText: 'concept', language: ''}] : [], statementCount: 0n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'available', value: null}, earliestUnavailable: null, terminal: null};
  const identities: BootstrapIdentitiesV1 = {concepts: rich ? [slots] : [], generationId: null, statementIds: []};
  const source = await f.merge.bootstrap.captureSource(f.db), captured = await f.merge.bootstrap.captureProbesIn(f.db, source, probes, identities);
  const input: BootstrapInputV1 = {source: captured.source, facts: captured.facts, probes, identities};
  const plan: BootstrapPreparationV1 = {concepts: rich ? [prepared] : [], import: {kind: 'prepared', membership: null, tagged: null, collections: [], linkedPredicate: null, typePredicates: [], relatedFieldProbe: null, subfieldPredicate: null, linkedStatements: [], relationStatements: [], membershipStatements: [], assignmentStatements: []}, repair: {kind: 'prepared', relation: null, rewrites: []}, cleanup: {kind: 'skipped'}, finalProjection: {kind: 'prepared', rawState: {revision: 2n, concepts: [], statements: [], annotations: [], relationConceptIds: []}, rules: []}, terminal: null};
  BootstrapInputV1Serde.decode(BootstrapInputV1Serde.encode(input)); BootstrapPreparationV1Serde.decode(BootstrapPreparationV1Serde.encode(plan));
  await f.db.exec('COMMIT');
  let recoveries = 0; const guard = new DatabaseGuard(f.db, undefined, () => {}, Promise.resolve());
  t.mock.method(guard, 'requireRecovery', () => {recoveries++;}); t.after(() => guard.close());
  const execution = new Execution(f.db, f.merge.bootstrap, captured, input, plan);
  return {...f, guard, captured, input, plan, execution, recoveries: () => recoveries, apply: () => apply(guard, f.merge.bootstrap, captured, input, plan)};
}
async function rejected(action: () => unknown | Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
function failure(value: unknown): BootstrapFailure {assert.ok(value instanceof BootstrapFailure); return value;}
function problem(value: unknown, phase: BootstrapProblem['phase']): BootstrapProblem {assert.ok(value instanceof BootstrapProblem); assert.equal(value.phase, phase); return value;}

test('actual prepared empty startup executes the whole schedule and commits once', async t => {
  const f = await setup(t), state = await f.apply();
  assert.deepEqual(state, {revision: 2n, concepts: [], statements: [], annotations: [], rules: []});
  assert.deepEqual(await f.db.get('SELECT legacy_imported,relation_semantics_version,revision FROM nal_state'), {legacy_imported: 1n, relation_semantics_version: 1n, revision: 2n});
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

test('borrowed executeIn runs the same schedule and leaves caller settlement intact', async t => {
  const f = await setup(t); await f.db.exec('BEGIN');
  const state = await executeIn(f.db, f.merge.bootstrap, f.captured, f.input, f.plan);
  assert.equal(state.revision, 2n); assert.equal(f.db.inTransaction, true);
  await f.db.exec('ROLLBACK'); assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 0n);
});

test('changed owned R1 rows are rejected before writes and confirm rollback', async t => {
  const f = await setup(t); await f.db.exec('UPDATE nal_state SET revision=9');
  const error = failure(await rejected(f.apply)); assert.equal(error.problem.code(), 'plugin_data_snapshot_changed');
  assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.equal(f.recoveries(), 0);
  assert.equal((await f.db.get('SELECT legacy_imported FROM nal_state'))?.legacy_imported, 0n);
});

test('incoherent finite input is a binding failure without committing source writes', async t => {
  const f = await setup(t), input = {...f.input, facts: {...f.input.facts, terms: []}, source: {...f.input.source, legacyImported: {state: 'available', value: true} as const}};
  const error = failure(await rejected(() => apply(f.guard, f.merge.bootstrap, f.captured, input, f.plan)));
  assert.equal(error.problem.code(), 'plugin_host_response_mismatch'); assert.deepEqual(error.outcome, {status: 'rolledBack'});
});

test('prepared concept method binds actual slots, snapshots and semantic representation', async t => {
  const f = await setup(t, true); await f.db.exec('BEGIN'); await f.captured.recheckIn(f.db);
  assert.equal(await f.execution.concept(key, 'import'), slots.conceptId); assert.equal(f.execution.context, 'network');
  const actual = await f.merge.bootstrap.readConceptIn(f.db, slots.conceptId);
  assert.equal(actual.label, 'Concept'); assert.equal(actual.preferredTerm.id, slots.termId);
  assert.deepEqual((await f.db.all('SELECT id FROM research_object_revisions ORDER BY object_kind')).map(row => row.id), ['concept-revision','term-revision']);
  assert.equal((await f.db.get('SELECT id FROM semantic_representations'))?.id, slots.representationId);
  assert.equal(f.db.inTransaction, true);
});

test('changed prepared concept readback refuses a prediction that a trigger invalidates', async t => {
  const f = await setup(t, true); await f.db.exec("CREATE TRIGGER changed_concept AFTER INSERT ON concepts BEGIN UPDATE concepts SET label='changed' WHERE id=new.id; END; BEGIN");
  const error = problem(await rejected(() => f.execution.concept(key, 'import')), 'conceptReadback');
  assert.equal(error.context, 'import'); assert.equal(error.code(), 'plugin_data_snapshot_changed'); assert.equal(f.execution.context, 'network');
  assert.equal((await f.db.get('SELECT count(*) AS n FROM research_object_revisions'))?.n, 1n);
});

for (const operation of ['COMMIT','ROLLBACK'] as const) for (const effect of ['deny','ignore'] as const)
  test(`actual ${effect} ${operation} retains original settlement and recovery classification`, async t => {
    const f = await setup(t), plan = operation === 'ROLLBACK' ? {...f.plan, finalProjection: {kind: 'deferred'} as const} : f.plan;
    f.db.authorizer({default: 'allow', [effect]: [{action: sqlite3.TRANSACTION, arg1: operation}]});
    const error = failure(await rejected(() => apply(f.guard, f.merge.bootstrap, f.captured, f.input, plan)));
    const confirmed = operation === 'COMMIT' && effect === 'deny';
    assert.equal(error.outcome.status, confirmed ? 'rolledBack' : 'unknown'); assert.equal(f.recoveries(), confirmed ? 0 : 1);
    assert.equal(f.db.inTransaction, !confirmed);
    if (operation === 'ROLLBACK') assert.ok(error.rollbackError instanceof SafeDatabaseError);
    else assert.equal(error.rollbackError, null);
  });

test('nested BEGIN preserves the caller transaction and its uncommitted revision', async t => {
  const f = await setup(t); await f.db.exec('BEGIN; UPDATE nal_state SET revision=8');
  const error = failure(await rejected(f.apply)); assert.deepEqual(error.outcome, {status: 'notStarted'});
  assert.equal(f.db.inTransaction, true); assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 8n); assert.equal(f.recoveries(), 0);
});

for (const settled of ['COMMIT','ROLLBACK'] as const) test(`physical ${settled} followed by completion error is unknown despite autocommit`, async t => {
  const f = await setup(t), exec = f.db.exec.bind(f.db), sentinel = new Error('synthetic completion fault');
  t.mock.method(f.db, 'exec', async (sql: string) => {if (sql === 'COMMIT') {await exec(settled); throw sentinel;} return exec(sql);});
  const error = failure(await rejected(f.apply)); assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: 2n});
  assert.equal(error.rollbackError, null); assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 1);
  assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, settled === 'COMMIT' ? 2n : 0n);
});

for (const sentinel of [undefined, Symbol('original startup unwind')]) {
  for (const mode of ['recheckIn','requireProbeIn'] as const) test(`${mode} ${String(sentinel)} unwinds without ordinary rollback`, async t => {
    const f = await setup(t); t.mock.method(f.captured, mode, async () => {throw sentinel;});
    assert.equal(await rejected(f.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
  });
  test(`unknown flag write ${String(sentinel)} retains the actual preceding import`, async t => {
    const f = await setup(t); t.mock.method(f.merge.bootstrap.repair_flag, 'grant', () => {throw sentinel;});
    assert.equal(await rejected(f.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT legacy_imported FROM nal_state'))?.legacy_imported, 1n);
  });
  test(`unknown prepared snapshot getter ${String(sentinel)} is not a structural rejection`, async t => {
    const f = await setup(t, true); await f.db.exec('BEGIN'); const term = await f.io.ensureTerm('term');
    Object.defineProperty(term, 'text', {get() {throw sentinel;}});
    assert.equal(await rejected(() => f.execution.saveSnapshot('termRevision','extra-revision','term',term.id,'fixture',term,KnowledgeTermSerde)), sentinel);
    assert.equal((await f.db.get('SELECT count(*) AS n FROM research_object_revisions'))?.n, 1n);
  });
}

test('annotation and mutation read entries observe actual current rows and preserve the transaction', async t => {
  const f = await setup(t); await f.db.exec("BEGIN; UPDATE nal_state SET revision=19; INSERT INTO nal_annotations VALUES('annotation','concept',NULL,'note')");
  assert.deepEqual(await loadLinkAnnotationsIn(f.db,f.merge.bootstrap,f.captured,f.input,f.plan), [{id:'annotation',targetKind:'concept',targetId:'concept',notePageId:'note'}]);
  assert.equal((await loadMutationStateIn(f.db,f.merge.bootstrap,f.captured,f.input,f.plan,[])).revision,19n); assert.equal(f.db.inTransaction,true);
});

for (const cause of [{kind:'owner',diagnostic:'owner unavailable'},{kind:'rejected',diagnostic:'invalidStructure'},{kind:'invalidStructure'},{kind:'missingConcept'},{kind:'invalidBinding',diagnostic:'coherent-input'}] as const)
  test(`problem clone retains independent ${cause.kind} cause and finite wire fields`, () => {
    const original = new BootstrapProblem('finalLoad','network',cause), copy = original.clone();
    assert.notEqual(copy,original);assert.notEqual(copy.cause,original.cause);assert.deepEqual(copy.toJSON(),original.toJSON());assert.equal(String(copy),String(original));
    const failure = new BootstrapFailure(copy,{status:'unknown',observedRevision:null});
    const encoded = encodeJsonValue(failure.toJSON()); assert.equal(new TextDecoder().decode(encoded).includes('observedRevision'),false);
    assert.deepEqual(BootstrapFailureSerde.encode(BootstrapFailureSerde.decode(encoded)),encoded);
  });

test('boxed error clone preserves private owners while finite diagnostics retain exact integers', () => {
  const data = new PluginDataError('fixture_failed','safe cause','package','resource',1,'read');data.safeCause='original';
  const original = BootstrapProblem.capture('finalLoad','network',new CaptureError('data',data)), copy = original.clone();
  assert.ok(copy.cause.kind==='capture');assert.ok(copy.cause.diagnostic.diagnostic instanceof PluginDataError);
  assert.notEqual(copy.cause.diagnostic.diagnostic,data);data.safeCause='changed';assert.equal(copy.cause.diagnostic.diagnostic.safeCause,'original');
  assert.notEqual(copy.cause.diagnostic.diagnostic,data);data.safeCause='changed';assert.equal(copy.cause.diagnostic.diagnostic.safeCause,'original');
  const database = SafeDatabaseError.sql('read',new Error('synthetic private SQL payload'));
  const owned = new BootstrapProblem('finalLoad','network',{kind:'database',diagnostic:database}).clone();assert.ok(owned.cause.kind==='database');assert.notEqual(owned.cause.diagnostic,database);
  assert.notEqual(owned.cause.diagnostic.originalSqlFailure,database.originalSqlFailure);
  const ownedCopy=owned.clone();assert.ok(ownedCopy.cause.kind==='database');assert.notEqual(ownedCopy.cause.diagnostic,database);assert.notEqual(ownedCopy.cause.diagnostic.originalSqlFailure,database.originalSqlFailure);
  const error = new BootstrapFailure(ownedCopy,{status:'unknown',observedRevision:9007199254740993n},database),encoded=encodeJsonValue(error.toJSON()),text=new TextDecoder().decode(encoded);
  assert.equal(text.includes('synthetic private SQL payload'),false);assert.equal(text.includes('originalSqlFailure'),false);assert.equal(text.includes('"observedRevision":9007199254740993'),true);
  assert.deepEqual(BootstrapFailureSerde.encode(BootstrapFailureSerde.decode(encoded)),encoded);
});
