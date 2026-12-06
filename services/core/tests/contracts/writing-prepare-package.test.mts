// The refusals of the preparation a package performs are the preparation's own failures
// (plan 5.18, fourth step, seventh slice). `prepareOwned` asks the package that provides the
// manuscript kind for the lookup and the preparation. A refusal the package declares, a failure
// of the plugin machinery around the operation, a record Core cannot read back and a kind no
// package prepares each reach the caller as the `WritingSubmissionError` the same event
// produced when Core materialized the submission itself — never the plugin's own error, which
// no caller of the preparation reads. The class is the one the package declared; the phase, the
// cause, the fence and SQLite's codes are the ones it reports. The stand-in
// (package-kind-fixture.mts) provides the kind: with one operation of the preparation refusing
// as each case states, and — undeclared by any test — refusing the materialization the way the
// writing package declares it. The original contract of the preparation
// (`writing-submission-original/prepare-contract-original.test.mts`, five cases) runs through
// the same stand-in. These contracts run no package: the real operation and its refusals run
// in the writing plugin's `test:acceptance:session-scope`.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AppStore} from '../../src/storage/app-store.mts';
import type {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {WritingSubmissionError, WritingSubmissionService, count, db, fixture, request, v4, type Fixture} from '../original/agent/writing-submission-original/preparation-original-fixture.mts';
import {sql} from '../original/agent/writing-submission-original/preparation-original-sql.mts';
import {borrowMutable, must} from '../original/agent/model-contracts-original/fixture.mts';
import type {WritingSubmissionRequest} from '../../src/agent/writing-submission.mts';
import {KIND, kindsWith, scopeKinds} from './package-kind-fixture.mts';

/** A refusal as the caller receives it: the storage failure's class and its diagnostic —
 * the operation it names and the fields it carries beside its class, phase and cause. */
interface Failure {readonly kind: string; readonly phase: string; readonly safeCause: string; readonly epoch: string | null; readonly sqlFence: string | null;
  readonly sqliteCode: string | null; readonly sqliteExtendedCode: number | null}
interface Refusal extends Failure {readonly operationId: string; readonly fields: readonly string[]}
const failure = (kind: string, phase: string, safeCause: string, fence: {readonly epoch?: string; readonly sqlFence?: string; readonly sqliteCode?: string; readonly sqliteExtendedCode?: number} = {}): Failure =>
  ({kind, phase, safeCause, epoch: fence.epoch ?? null, sqlFence: fence.sqlFence ?? null, sqliteCode: fence.sqliteCode ?? null, sqliteExtendedCode: fence.sqliteExtendedCode ?? null});
/** A store whose kind the stand-in provides, with one operation of the preparation answered
 * by `answer` instead; the scope check and the other operation stay the stand-in's. */
function instead(store: AppStore, operation: 'lookup' | 'prepare', answer: () => unknown): AppStore {
  const standIn = scopeKinds(store), declared = standIn.provider(KIND)!.prepare!;
  const replaced = operation === 'lookup' ? declared.lookup.name : declared.operation.name;
  return store.withSessionKinds(kindsWith(async call => {
    if (call.operation === replaced) return answer();
    if (call.operation === declared.lookup.name) return standIn.lookup(KIND, call.payload as never);
    if (call.operation === declared.operation.name) return standIn.prepare(KIND, call.payload as never);
    return standIn.check(KIND, call.payload as never);
  }, true));
}
/** The same with the operation refusing as `refusal` says. */
const refusing = (store: AppStore, operation: 'lookup' | 'prepare', refusal: () => Error): AppStore =>
  instead(store, operation, () => {throw refusal();});
/** Prepares `input`, a fresh request when none is given, over `store`, and returns the refusal; a preparation that is admitted fails the test. */
async function refusalOf(store: AppStore, f: Fixture, input: WritingSubmissionRequest = request(f, v4())): Promise<Refusal> {
  try {await WritingSubmissionService.fromAppStore(store).prepare(f.models, input);}
  catch (cause) {
    assert.ok(cause instanceof WritingSubmissionError && cause.kind === 'Storage', `the refusal is not the preparation's own: ${String(cause)}`);
    const failure_ = (cause.original as {failure: SqlImmediateFailure}).failure, detail = failure_.diagnostic();
    assert.ok(detail !== undefined, 'the storage failure carries no diagnostic');
    const wire = detail.toJSON();
    return {kind: failure_.kind, phase: detail.phase, safeCause: detail.safeCause, epoch: detail.epoch, sqlFence: detail.sqlFence,
      sqliteCode: detail.sqliteCode, sqliteExtendedCode: detail.sqliteExtendedCode, operationId: detail.operationId, fields: Object.keys(wire).sort()};
  }
  assert.fail('the preparation was admitted');
}
/** The same as the caller's class, phase, cause and fence alone. */
async function refused(store: AppStore, f: Fixture): Promise<Failure> {
  const {operationId, fields, ...rest} = await refusalOf(store, f);
  void operationId; void fields;
  return rest;
}
const recoveryRequired = (cause: unknown): boolean => {
  for (let current = cause; current !== null && typeof current === 'object'; current = (current as {cause?: unknown}).cause) {
    if ('code' in current && (current as {code?: unknown}).code === 'data_recovery_required') return true;
  }
  return false;
};

test('a refusal the package declares is the preparation\'s own failure: its class, with the phase and the cause it reports', async t => {
  const f = await fixture(t, true), before = await count(f), epoch = randomUUID();
  const cases: readonly [Error, Failure][] = [
    // A scope the package does not confirm and a request it refuses, as the scope check and the request's validation gave them.
    [new PluginDeclaredError('unbound', 'the manuscript is archived', {}), failure('Invalid', 'writing-prepare-materialize', 'writing_binding_unavailable')],
    [new PluginDeclaredError('invalid_input', 'the request is refused', {}), failure('Invalid', 'writing-prepare-materialize', 'writing_input_invalid')],
    // The classes of a failure of the records keep what the package reports, its fence included.
    [new PluginDeclaredError('invalid', 'the context is over its budget', {phase: 'writing-prepare-context', safeCause: 'writing_context_budget_exceeded', epoch, sqlFence: '7'}),
      failure('Invalid', 'writing-prepare-context', 'writing_context_budget_exceeded', {epoch, sqlFence: '7'})],
    [new PluginDeclaredError('conflict', 'the file changed', {phase: 'writing-prepare', safeCause: 'writing_context_conflict'}), failure('Conflict', 'writing-prepare', 'writing_context_conflict')],
    [new PluginDeclaredError('unavailable', 'the source cannot be read', {phase: 'writing-prepare', safeCause: 'writing_context_unavailable'}), failure('Unavailable', 'writing-prepare', 'writing_context_unavailable')],
    // A class Core does not know is a failure it cannot classify, and a field it cannot read is not kept.
    [new PluginDeclaredError('budget', 'over the budget', {}), failure('Unavailable', 'writing-prepare-materialize', 'writing_preparation_unavailable')],
    [new PluginDeclaredError('invalid', 'a fence that is not one', {phase: 'writing-prepare', safeCause: 'writing_context_invalid', epoch: 'yesterday', sqlFence: 'soon'}),
      failure('Invalid', 'writing-prepare', 'writing_context_invalid')],
  ];
  for (const operation of ['lookup', 'prepare'] as const) for (const [declared, expected] of cases) {
    assert.deepEqual(await refused(refusing(f.store, operation, () => declared), f), expected, `${operation}: ${String(declared)}`);
  }
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});

test('a failure of the plugin machinery is unknown or unavailable by its outcome, as a worker that failed was', async t => {
  const f = await fixture(t, true), before = await count(f);
  const cases: readonly [Error, Failure][] = [
    [new PluginDataError('plugin_operation_outcome_unknown', 'the commit is not confirmed', 'unknown'), failure('Unknown', 'writing-prepare-package', 'plugin_operation_outcome_unknown')],
    [new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted'), failure('Unavailable', 'writing-prepare-package', 'plugin_operation_unavailable')],
    [new PluginDataError('plugin_operation_refused', 'the operation was refused', 'rolledBack'), failure('Unavailable', 'writing-prepare-package', 'plugin_operation_unavailable')],
    // A failure of Core itself around the operation says nothing about what was written.
    [new Error('a failure of Core itself'), failure('Unknown', 'writing-prepare-package', 'plugin_operation_outcome_unknown')],
  ];
  for (const operation of ['lookup', 'prepare'] as const) for (const [failed, expected] of cases) {
    assert.deepEqual(await refused(refusing(f.store, operation, () => failed), f), expected, `${operation}: ${String(failed)}`);
  }
  assert.equal(await count(f), before, 'a preparation whose package failed left a record behind');
});

test('a record the package reports corrupt blocks the data owner, as Core does for its own SQL operations', async t => {
  const f = await fixture(t, true);
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => new PluginDeclaredError('corrupt', 'the records hold a submission without its receipt', {phase: 'writing-prepare', safeCause: 'writing_prepare_orphaned_data'})), f),
    failure('Corrupt', 'writing-prepare', 'writing_prepare_orphaned_data'));
  // The owner stays blocked until the application restarts.
  await assert.rejects(f.store.connection(), recoveryRequired);
});

test('a package that answers settled without a record in Core leaves the preparation corrupt; a missing record is reported and does not block the owner', async t => {
  const f = await fixture(t, true);
  const settled = {epoch: randomUUID(), sqlFence: '7', receipt: true, replayed: true};
  assert.deepEqual(await refused(instead(f.store, 'prepare', () => settled), f), failure('Corrupt', 'writing-prepare-record', 'submission_record_missing'));
  await f.store.connection().then(guard => guard.close());
});

test('a kind no package prepares leaves the preparation unavailable: Core keeps no preparation of its own', async t => {
  const f = await fixture(t, true), before = await count(f);
  assert.deepEqual(await refused(f.store.withSessionKinds(undefined), f), failure('Unavailable', 'writing-prepare-materialize', 'writing_preparation_unavailable'));
  assert.equal(await count(f), before, 'an unavailable preparation left a record behind');
});

test('a failure of the SQL layer keeps the codes SQLite gave, as the package read them from Core\'s participant; a field that is not such a code is not kept', async t => {
  const f = await fixture(t, true), before = await count(f), epoch = randomUUID();
  const record = (codes: Readonly<Record<string, unknown>>) => new PluginDeclaredError('unavailable', 'the record was not written',
    {code: 'DATA_SQL_UNAVAILABLE', phase: 'writing-prepare-record', safeCause: 'sql_registration_failed', epoch, sqlFence: '7', ...codes});
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811})), f),
    failure('Unavailable', 'writing-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7', sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}));
  // A driver's code in its own spelling is kept as it is; text that is not a code, and a number that is not one of SQLite's, are not.
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'SQLITE_CONSTRAINT_TRIGGER', sqliteExtendedCode: 1811})), f),
    failure('Unavailable', 'writing-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7', sqliteCode: 'SQLITE_CONSTRAINT_TRIGGER', sqliteExtendedCode: 1811}));
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'select secret from credentials', sqliteExtendedCode: 1.5})), f),
    failure('Unavailable', 'writing-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7'}));
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});

// The application reads a failed preparation as rejected — a refusal that left nothing behind, which it reports as such — only by
// these facts of the diagnostic: the phase of the materialization, the class and a cause it documents for that class, the request's
// own identity, and every field the diagnostic carries (`apps/web/src/core/features/agent/writingPreparationRejection.ts`). A refusal
// under any other name is an outcome it cannot confirm. The causes are the host's own materialization's.
const DOCUMENTED: Readonly<Record<string, readonly string[]>> = {Conflict: ['writing_context_changed', 'writing_input_changed', 'writing_instructions_unauthorized'],
  Invalid: ['writing_binding_unavailable', 'writing_context_invalid', 'writing_context_budget_exceeded', 'writing_input_invalid', 'writing_instructions_scope_invalid',
    'writing_instructions_budget_exceeded', 'writing_instructions_encoding_invalid']};
test('the stand-in declares the materialization\'s refusals as the writing package does: the materialization\'s phase and the cause the application documents for the class', async t => {
  const f = await fixture(t, true), before = await count(f);
  // A file the request froze at another digest than the disk holds now.
  const stale = request(f, v4()), staleId = stale.requestId;
  borrowMutable(must(stale.context.files[0])).expectedDiskSha256 = '0'.repeat(64);
  const changed = await refusalOf(f.store, f, stale);
  // A conversation that was archived after the request was formed.
  const formed = request(f, v4());
  await db(f, connection => connection.run(sql('contract', 6), []));
  const archived = await refusalOf(f.store, f, formed);
  for (const [refusal, id] of [[changed, staleId], [archived, formed.requestId]] as const) {
    assert.equal(refusal.phase, 'writing-prepare-materialize', refusal.safeCause);
    assert.ok((DOCUMENTED[refusal.kind] ?? []).includes(refusal.safeCause), `${refusal.kind}: ${refusal.safeCause}`);
    assert.equal(refusal.operationId, id);
    assert.deepEqual(refusal.fields, ['epoch', 'operationId', 'phase', 'safeCause', 'sqlFence', 'sqliteCode', 'sqliteExtendedCode']);
  }
  assert.deepEqual([changed.kind, changed.safeCause], ['Conflict', 'writing_context_changed']);
  assert.deepEqual([archived.kind, archived.safeCause], ['Invalid', 'writing_binding_unavailable']);
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});
