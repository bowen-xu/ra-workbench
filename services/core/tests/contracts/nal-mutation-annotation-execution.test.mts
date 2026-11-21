import assert from 'node:assert/strict';
import type {Connection} from '../../src/storage/connection.mts';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture} from './nal-mutation-annotation-fixture.mts';
import {Execution, apply as mutate} from '../../src/runtime-plugins/literature-nal-mutation/execute.mts';
import {apply as annotate, applyLinkIn} from '../../src/runtime-plugins/literature-nal-annotation/execute.mts';
import {MutationFailure, MutationProblem} from '../../src/runtime-plugins/literature-nal-mutation/outcome.mts';
import {AnnotationFailure, AnnotationProblem} from '../../src/runtime-plugins/literature-nal-annotation/outcome.mts';
import {BootstrapProblem} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {NotesError} from '../../src/notes/error.mts';
import {createPageWithPaperIn} from '../../src/notes/page-creation.mts';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NalTermSerde, type NalStatement} from '@research-assistant/workbench-backend-sdk/nal-state';
import {NalMutationSerde, type NalMutation, type NalMutationPlan, type NalStatementPreparation} from '@research-assistant/workbench-backend-sdk/nal-mutation';
import {NalAnnotationPrepareInputSerde, NalAnnotationPreparationSerde, type NalAnnotationPrepareInput, type NalAnnotationPreparation} from '@research-assistant/workbench-backend-sdk/nal-annotation-prepare';
import type {NalAnnotation} from '@research-assistant/workbench-backend-sdk/nal-annotation';

type Fixture = Awaited<ReturnType<typeof fixture>>;
const conceptSeed = async (db: Connection) => {await db.exec("INSERT INTO concepts(id,label) VALUES('concept','Concept')");};
const annotation: NalAnnotation = {id: 'annotation', targetKind: 'concept', targetId: 'concept', notePageId: 'note'};
const noOp = {kind: 'unlink_annotation', id: 'missing'} as const;
const noOpPlan = {kind: 'unlinkAnnotation', id: 'missing'} as const;
async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
function mutationFailure(value: unknown): MutationFailure {assert.ok(value instanceof MutationFailure); return value;}
function annotationFailure(value: unknown): AnnotationFailure {assert.ok(value instanceof AnnotationFailure); return value;}
function request(f: Fixture, original: NalMutation = noOp, plan: NalMutationPlan = noOpPlan) {
  const {request: input, prepared} = f.mutation(original, plan);
  return {input, prepared, execution: new Execution(f.db, f.resources, f.captured, input, prepared, original, 2n), apply: (revision = 2n) => mutate(f.guard, f.resources, f.captured, input, prepared, original, revision)};
}
function creation(f: Fixture, value = annotation, title = '  Original title  ') {
  const input: NalAnnotationPrepareInput = {bootstrap: f.input, request: {targetKind: value.targetKind, targetId: value.targetId, title}, identities: {pageId: value.notePageId, annotationId: value.id}};
  const plan: NalAnnotationPreparation = {bootstrap: f.plan, decision: {kind: 'create', annotation: value, rawTitle: title, link: {kind: 'readActive', annotations: [], target: value.targetKind === 'concept' ? {kind: 'concept', id: value.targetId} : {kind: 'statement', id: value.targetId}}}};
  NalAnnotationPrepareInputSerde.decode(NalAnnotationPrepareInputSerde.encode(input)); NalAnnotationPreparationSerde.decode(NalAnnotationPreparationSerde.encode(plan));
  return {input, plan, apply: () => annotate(f.guard, f.resources.annotation, f.captured, input, plan)};
}

test('actual no-op mutation commits preceding startup effects and increments revision', async t => {
  const f = await fixture(t), state = await request(f).apply(); assert.equal(state.revision, 3n);
  assert.deepEqual(await f.db.get('SELECT legacy_imported,relation_semantics_version,revision FROM nal_state'), {legacy_imported: 1n, relation_semantics_version: 1n, revision: 3n});
  assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

const term = {kind: 'concept', id: 'concept'} as const;
const termPlan = {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'} as const;
const statementSource: NalStatement = {id: 'statement', subject: term, predicate: term, origin: 'human'};
const statementPlan: NalStatementPreparation = {kind: 'ready', id: 'statement', origin: 'human', subject: termPlan, predicate: termPlan, subjectJson: new TextDecoder().decode(NalTermSerde.encode(term)), predicateJson: new TextDecoder().decode(NalTermSerde.encode(term))};
const actions: readonly {original: NalMutation; plan: NalMutationPlan; seed?: string}[] = [
  {original: {kind: 'delete_concept', id: 'concept'}, plan: {kind: 'deleteConcept', id: 'concept', missingRejection: 'missingConcept'}},
  {original: {kind: 'set_concept_kind', conceptId: 'concept', conceptKind: 'relation'}, plan: {kind: 'setConceptKind', conceptId: 'concept', term: termPlan, afterTerm: {kind: 'readUsage', conceptKind: 'relation', onUsed: {kind: 'continue'}}}},
  {original: {kind: 'set_transitivity', relationConceptId: 'concept', enabled: false}, plan: {kind: 'setTransitivity', relationConceptId: 'concept', term: termPlan, action: {kind: 'disable'}}},
  {original: {kind: 'add_statements', statements: [statementSource]}, plan: {kind: 'addStatements', batch: {kind: 'prepared', statements: [statementPlan]}}},
  {original: {kind: 'delete_statement', id: 'statement'}, plan: {kind: 'deleteStatement', id: 'statement', missingRejection: 'missingStatement'}, seed: `INSERT INTO nal_statements VALUES('statement','{"kind":"concept","id":"concept"}','{"kind":"concept","id":"concept"}','human')`},
  {original: {kind: 'link_annotation', annotation}, plan: {kind: 'linkAnnotation', annotation, link: {kind: 'readActive', annotations: [], target: {kind: 'concept', id: 'concept'}}}},
  {original: {kind: 'unlink_annotation', id: 'annotation'}, plan: {kind: 'unlinkAnnotation', id: 'annotation'}, seed: "INSERT INTO nal_annotations VALUES('annotation','concept',NULL,'note')"},
];
for (const item of actions) test(`actual ${item.original.kind} executes original fixed SQL and final state read`, async t => {
  const f = await fixture(t, async db => {await conceptSeed(db); await db.exec("INSERT INTO note_pages(id,status) VALUES('note','active')"); if (item.seed) await db.exec(item.seed);});
  let relationQueries = 0; const grant = f.resources.relationKind.grant.bind(f.resources.relationKind);
  t.mock.method(f.resources.relationKind, 'grant', () => {relationQueries++; return grant();});
  const state = await request(f, item.original, item.plan).apply(); assert.equal(state.revision, 3n); assert.equal(f.db.inTransaction, false);
  if (item.original.kind === 'delete_concept') assert.equal(state.concepts.length, 0);
  if (item.original.kind === 'set_concept_kind') assert.equal(state.concepts[0]?.conceptKind, 'relation');
  if (item.original.kind === 'set_transitivity') {assert.ok(relationQueries > 0); assert.deepEqual(state.rules, []);}
  if (item.original.kind === 'add_statements') assert.deepEqual(state.statements, [statementSource]);
  if (item.original.kind === 'delete_statement') assert.deepEqual(state.statements, []);
  if (item.original.kind === 'link_annotation') assert.deepEqual(state.annotations, [annotation]);
  if (item.original.kind === 'unlink_annotation') assert.deepEqual(state.annotations, []);
});

test('startup precedes CAS, while CAS precedes malformed original mutation encoding', async t => {
  const f = await fixture(t), r = request(f); let codecs = 0;
  t.mock.method(NalMutationSerde, 'encode', () => {codecs++; throw new SerdeError();});
  const failure = mutationFailure(await rejected(() => r.apply(1n)));
  assert.equal(failure.problem.phase, 'revisionCheck'); assert.equal(failure.problem.code(), 'version_conflict');
  assert.equal(codecs, 0); assert.equal(failure.outcome.status, 'rolledBack');
  assert.equal((await f.db.get('SELECT legacy_imported,revision FROM nal_state'))?.legacy_imported, 0n);
});

test('known startup binding remains a boxed BootstrapProblem and confirms rollback', async t => {
  const f = await fixture(t), r = request(f); Reflect.set(r.prepared, 'bootstrap', {...f.plan, finalProjection: {kind: 'deferred'}});
  const failure = mutationFailure(await rejected(r.apply)); assert.equal(failure.problem.phase, 'startup');
  assert.ok(failure.problem.cause.kind === 'startup'); assert.ok(failure.problem.cause.diagnostic instanceof BootstrapProblem);
  assert.equal(failure.outcome.status, 'rolledBack'); assert.equal(f.recoveries(), 0);
});

for (const kind of ['concept', 'statement'] as const) test(`actual Notes creation and ${kind} link use nullable SQL parameters and one commit`, async t => {
  const f = await fixture(t, conceptSeed), value = {...annotation, targetKind: kind, targetId: kind === 'concept' ? 'concept' : 'statement'};
  const c = creation(f, value), result = await c.apply(); assert.deepEqual(result, value); assert.notEqual(result, value);
  assert.deepEqual(await f.db.get('SELECT title,status FROM note_pages WHERE id=?1', ['note']), {title: 'Original title', status: 'active'});
  assert.equal((await f.db.get('SELECT count(*) AS n FROM note_blocks WHERE page_id=?1', ['note']))?.n, 1n);
  assert.deepEqual(await f.db.get('SELECT concept_id,statement_id,note_page_id FROM nal_annotations'), {concept_id: kind === 'concept' ? 'concept' : null, statement_id: kind === 'statement' ? 'statement' : null, note_page_id: 'note'});
  assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 3n); assert.equal(f.db.inTransaction, false);
});

test('existing annotation commits startup without title validation, activity check or shared return alias', async t => {
  const f = await fixture(t, async db => {await conceptSeed(db); await db.exec("INSERT INTO nal_annotations VALUES('annotation','concept',NULL,'note')");});
  const c = creation(f, annotation, 'x'.repeat(10001)); Reflect.set(c.plan, 'decision', {kind: 'existing', annotation});
  const result = await c.apply(); assert.deepEqual(result, annotation); assert.notEqual(result, annotation);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM note_pages'))?.n, 0n);
  assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 2n);
  Reflect.set(result, 'notePageId', 'caller changed'); assert.equal(annotation.notePageId, 'note');
});

test('known note title rejection rolls back startup and creates neither page nor link', async t => {
  const f = await fixture(t, conceptSeed), c = creation(f, annotation, 'x'.repeat(10001));
  const failure = annotationFailure(await rejected(c.apply)); assert.equal(failure.problem.phase, 'createNote');
  assert.ok(failure.problem.cause.kind === 'noteCreation'); assert.equal(failure.problem.cause.diagnostic.safeCause, '笔记标题过长');
  assert.equal(failure.outcome.status, 'rolledBack'); assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 0n);
});

test('actual Core Notes SQL failure becomes its original safe note diagnostic and rolls back earlier page insertion', async t => {
  const f = await fixture(t, conceptSeed); await f.db.exec("CREATE TRIGGER fail_note_block BEFORE INSERT ON note_blocks BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_BLOCK'); END;");
  const failure = annotationFailure(await rejected(creation(f).apply)); assert.equal(failure.outcome.status, 'rolledBack');
  assert.ok(failure.problem.cause.kind === 'noteCreation'); const diagnostic = failure.problem.cause.diagnostic;
  assert.equal(diagnostic.code, 'storage_error'); assert.equal(diagnostic.database?.sqliteExtendedCode, 1811);
  assert.equal(diagnostic.database?.originalSqlFailure?.message().includes('PRIVATE_SYNTHETIC_BLOCK'), true);
  assert.equal(new TextDecoder().decode(encodeJsonValue(failure.toJSON())).includes('PRIVATE_SYNTHETIC_BLOCK'), false);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM note_pages'))?.n, 0n); assert.equal(f.recoveries(), 0);
});

for (const sentinel of [undefined, Symbol('original execution unwind')]) {
  for (const owner of ['mutation', 'annotation'] as const) test(`${owner} startup ${String(sentinel)} retains its actual open transaction`, async t => {
    const f = await fixture(t); t.mock.method(f.captured, 'recheckIn', async () => {throw sentinel;});
    const action = owner === 'mutation' ? request(f).apply : creation(f).apply;
    assert.equal(await rejected(action), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
  });
  test(`unknown mutation codec ${String(sentinel)} retains preceding startup writes`, async t => {
    const f = await fixture(t), r = request(f); t.mock.method(NalMutationSerde, 'encode', () => {throw sentinel;});
    assert.equal(await rejected(r.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 2n);
  });
  test(`unknown Notes writer ${String(sentinel)} retains its task identity and preceding startup`, async t => {
    const f = await fixture(t, conceptSeed), c = creation(f), run = f.db.run.bind(f.db);
    t.mock.method(f.db, 'run', async (sql: string, ...args: Parameters<typeof run> extends [unknown, ...infer T] ? T : never) => {if (sql.includes('insert into note_pages')) throw sentinel; return run(sql, ...args);});
    assert.equal(await rejected(c.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 2n);
  });
  test(`unknown term read ${String(sentinel)} is not a boxed data error`, async t => {
    const f = await fixture(t, conceptSeed), r = request(f); t.mock.method(f.resources.termConcept, 'grant', () => {throw sentinel;});
    await f.db.exec('BEGIN'); assert.equal(await rejected(() => r.execution.term({kind: 'concept', id: 'concept'}, {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'})), sentinel);
    assert.equal(f.db.inTransaction, true);
  });
  test(`unknown mutation final-load getter ${String(sentinel)} retains all preceding writes`, async t => {
    const f = await fixture(t), r = request(f); Object.defineProperty(r.prepared, 'ruleProjection', {get() {throw sentinel;}});
    assert.equal(await rejected(r.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 3n);
  });
  test(`unknown mutation revision resource ${String(sentinel)} is not a data rejection`, async t => {
    const f = await fixture(t), r = request(f); t.mock.method(f.resources.annotation.revisionIncrement(), 'grant', () => {throw sentinel;});
    assert.equal(await rejected(r.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 2n);
  });
  test(`unknown annotation insert resource ${String(sentinel)} retains the actual newly written note`, async t => {
    const f = await fixture(t, conceptSeed), c = creation(f); t.mock.method(f.resources.annotation.insert, 'grant', () => {throw sentinel;});
    assert.equal(await rejected(c.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT count(*) AS n FROM note_pages'))?.n, 1n);
    assert.equal((await f.db.get('SELECT count(*) AS n FROM note_blocks'))?.n, 1n);
    assert.equal((await f.db.get('SELECT count(*) AS n FROM nal_annotations'))?.n, 0n);
  });
  test(`unknown mutation annotation activity read ${String(sentinel)} is not a boxed link error`, async t => {
    const f = await fixture(t, conceptSeed), item = actions.find(value => value.original.kind === 'link_annotation'); assert.ok(item);
    const r = request(f, item.original, item.plan); t.mock.method(f.resources.annotation.noteActive, 'grant', () => {throw sentinel;});
    assert.equal(await rejected(r.apply), sentinel); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 2n);
  });
  test(`unknown borrowed annotation load ${String(sentinel)} is not a boxed startup error`, async t => {
    const f = await fixture(t); t.mock.method(f.resources.bootstrap().state_revision, 'grant', () => {throw sentinel;});
    await f.db.exec('BEGIN'); assert.equal(await rejected(() => applyLinkIn(f.db, f.resources.annotation, f.captured, f.input, f.plan, annotation, {kind: 'readActive', annotations: [], target: {kind: 'concept', id: 'concept'}})), sentinel);
    assert.equal(f.db.inTransaction, true);
  });
}

for (const operation of ['COMMIT', 'ROLLBACK'] as const) for (const effect of ['deny', 'ignore'] as const) for (const owner of ['mutation', 'annotation'] as const)
  test(`${owner} actual ${effect} ${operation} retains original settlement classification`, async t => {
    const f = await fixture(t, conceptSeed), r = request(f), c = creation(f);
    if (operation === 'ROLLBACK') {Reflect.set(r.prepared, 'decision', {kind: 'deferredAfterBootstrap'}); Reflect.set(c.plan, 'decision', {kind: 'targetMissing'});}
    f.db.authorizer({default: 'allow', [effect]: [{action: sqlite3.TRANSACTION, arg1: operation}]});
    const cause = await rejected(owner === 'mutation' ? r.apply : c.apply);
    const failure = owner === 'mutation' ? mutationFailure(cause) : annotationFailure(cause), confirmed = operation === 'COMMIT' && effect === 'deny';
    assert.equal(failure.outcome.status, confirmed ? 'rolledBack' : 'unknown'); assert.equal(f.db.inTransaction, !confirmed);
    assert.equal(f.recoveries(), confirmed ? 0 : 1); assert.equal(failure.rollbackError !== null, operation === 'ROLLBACK');
  });

for (const owner of ['mutation', 'annotation'] as const) {
  test(`${owner} nested BEGIN preserves the caller's original transaction`, async t => {
    const f = await fixture(t), r = request(f), c = creation(f); await f.db.exec('BEGIN; UPDATE nal_state SET revision=8');
    const cause = await rejected(owner === 'mutation' ? r.apply : c.apply);
    const failure = owner === 'mutation' ? mutationFailure(cause) : annotationFailure(cause);
    assert.equal(failure.outcome.status, 'notStarted'); assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 0);
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, 8n);
  });
  for (const settlement of ['COMMIT', 'ROLLBACK'] as const) test(`${owner} physical ${settlement} then completion error is unknown despite autocommit`, async t => {
    const f = await fixture(t, conceptSeed), r = request(f), c = creation(f), exec = f.db.exec.bind(f.db);
    t.mock.method(f.db, 'exec', async (sql: string) => {if (sql === 'COMMIT') {await exec(settlement); throw new Error('synthetic completion fault');} return exec(sql);});
    const cause = await rejected(owner === 'mutation' ? r.apply : c.apply);
    const failure = owner === 'mutation' ? mutationFailure(cause) : annotationFailure(cause);
    assert.equal(failure.outcome.status, 'unknown'); assert.equal(failure.rollbackError, null); assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 1);
    if (failure instanceof MutationFailure) assert.deepEqual(failure.outcome, {status: 'unknown', observedRevision: 3n});
    assert.equal((await f.db.get('SELECT revision FROM nal_state'))?.revision, settlement === 'COMMIT' ? 3n : 0n);
  });
}

test('statement prefix writes occur before a later original preparation rejection in a borrowed transaction', async t => {
  const f = await fixture(t, conceptSeed), r = request(f), source: NalStatement = {id: 'statement', subject: {kind: 'concept', id: 'concept'}, predicate: {kind: 'concept', id: 'concept'}, origin: 'human'};
  const prepared: NalStatementPreparation = {kind: 'ready', id: source.id, origin: source.origin, subject: {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'}, predicate: {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'}, subjectJson: new TextDecoder().decode(NalTermSerde.encode(source.subject)), predicateJson: new TextDecoder().decode(NalTermSerde.encode(source.predicate))};
  await f.db.exec('BEGIN'); const cause = await rejected(() => r.execution.statements([source, {...source, id: 'later'}], {kind: 'prepared', statements: [prepared, {kind: 'rejectedIdentity', id: 'later', origin: 'human', reason: 'invalidStatementIdentityOrOrigin'}]}));
  assert.ok(cause instanceof MutationProblem); assert.equal(cause.phase, 'mutation');
  assert.equal((await f.db.get('SELECT count(*) AS n FROM nal_statements'))?.n, 1n); assert.equal(f.db.inTransaction, true);
});

test('known term codec failure remains binding, while unknown codec failures preserve exact identity', async t => {
  const f = await fixture(t, conceptSeed), r = request(f), source: NalStatement = {id: 'statement', subject: {kind: 'concept', id: 'concept'}, predicate: {kind: 'concept', id: 'concept'}, origin: 'human'};
  const prepared: NalStatementPreparation = {kind: 'ready', id: source.id, origin: source.origin, subject: {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'}, predicate: {kind: 'concept', id: 'concept', missingRejection: 'missingTerm'}, subjectJson: '{}', predicateJson: '{}'};
  await f.db.exec('BEGIN');
  for (const cause of [new SerdeError(), undefined, Symbol('original statement codec unwind')]) {
    const mock = t.mock.method(NalTermSerde, 'encode', () => {throw cause;}); const result = await rejected(() => r.execution.statement(source, prepared)); mock.mock.restore();
    if (cause instanceof SerdeError) {assert.ok(result instanceof MutationProblem); assert.equal(result.phase, 'statementInsert'); assert.equal(result.code(), 'plugin_host_response_mismatch');}
    else assert.equal(result, cause);
  }
  assert.equal((await f.db.get('SELECT count(*) AS n FROM nal_statements'))?.n, 0n); assert.equal(f.db.inTransaction, true);
});

test('actual borrowed Notes writer classifies SQLite errors and leaves settlement to its caller', async t => {
  const f = await fixture(t); await f.db.exec("CREATE TRIGGER fail_page BEFORE INSERT ON note_pages BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_PAGE'); END; BEGIN");
  const cause = await rejected(() => createPageWithPaperIn(f.db, {title: 'safe title', parentPageId: null, parentBlockPosition: null}, null, 'note'));
  assert.ok(cause instanceof NotesError); assert.equal(cause.kind, 'Database'); assert.ok(cause.cause instanceof Error);
  assert.equal(f.db.inTransaction, true);
});
