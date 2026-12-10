// The refusals of the preparation a package performs are the preparation's own failures
// (plan 5.18, fourth step, seventh slice). `prepareOwned` asks the package that provides the
// manuscript kind for the lookup and the preparation. A refusal the package declares, a failure
// of the plugin machinery around the operation, a record Core cannot read back and a kind no
// package prepares each reach the caller as the `WorkspaceSubmissionError` the same event
// produced when Core materialized the submission itself — never the plugin's own error, which
// no caller of the preparation reads. The class is the one the package declared; the phase, the
// cause, the fence and SQLite's codes are the ones it reports. The stand-in
// (package-kind-fixture.mts) provides the kind: with one operation of the preparation refusing
// as each case states, and — undeclared by any test — refusing the materialization the way the
// writing package declares it. The original contract of the preparation
// (`writing-submission-original/prepare-contract-original.test.mts`, five cases) runs through
// the same stand-in. These contracts run no package: the real operation and its refusals run
// in the writing plugin's `test:acceptance:session-scope`.
//
// The two families of the queue — the preview of a queued message and a queued compaction —
// are prepared in the package the same way (plan 5.18, fourth step, eighth slice): Core states
// the request with the identity of the family's receipt and the queue's part of the request,
// and the participant admits the request before the record and books the queue's records
// after it. A refusal the package declares is the family's own failure for the same refusal,
// as the family's transaction stated it while Core prepared it itself: the queue preview kept
// the steps of its materialization and the queue's domain answers, the queued compaction
// stated every refusal of the materialization as the domain's answer. The participant's own
// contracts are in `plugin-data-agent-sessions-preparation.test.mts`; the real operation
// runs in the writing plugin's `test:acceptance:preparation`.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AppStore} from '../../src/storage/app-store.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {WorkspaceSubmissionError, WorkspaceSubmissionService, count, db, fixture, request, v4, wireRequest, type Fixture} from '../original/agent/writing-submission-original/preparation-original-fixture.mts';
import {sql} from '../original/agent/writing-submission-original/preparation-original-sql.mts';
import {borrowMutable, must} from '../original/agent/model-contracts-original/fixture.mts';
import type {WorkspaceSubmissionRequest} from '../../src/agent/workspace-submission.mts';
import {KIND, kindsWith, scopeKinds} from './package-kind-fixture.mts';
import {ownQueueFailure, queueFailure, type QueueFamily} from '../../src/agent/workspace-submission/queue-failure.mts';
import {InstructionReadError} from '../../src/agent/instructions.mts';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import * as preview from '../../src/agent/workspace-queue-preview.mts';
import {QueuePreviewError} from '../../src/agent/workspace-queue-preview.mts';
import * as writingQueue from '../../src/agent/workspace-queue.mts';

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
async function refusalOf(store: AppStore, f: Fixture, input: WorkspaceSubmissionRequest = request(f, v4())): Promise<Refusal> {
  try {await WorkspaceSubmissionService.fromAppStore(store).prepare(f.models, input);}
  catch (cause) {
    assert.ok(cause instanceof WorkspaceSubmissionError && cause.kind === 'Storage', `the refusal is not the preparation's own: ${String(cause)}`);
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
    [new PluginDeclaredError('unbound', 'the manuscript is archived', {}), failure('Invalid', 'workspace-prepare-materialize', 'workspace_binding_unavailable')],
    [new PluginDeclaredError('invalid_input', 'the request is refused', {}), failure('Invalid', 'workspace-prepare-materialize', 'workspace_input_invalid')],
    // The classes of a failure of the records keep what the package reports, its fence included.
    [new PluginDeclaredError('invalid', 'the context is over its budget', {phase: 'workspace-prepare-context', safeCause: 'workspace_context_budget_exceeded', epoch, sqlFence: '7'}),
      failure('Invalid', 'workspace-prepare-context', 'workspace_context_budget_exceeded', {epoch, sqlFence: '7'})],
    [new PluginDeclaredError('conflict', 'the file changed', {phase: 'workspace-prepare', safeCause: 'workspace_context_conflict'}), failure('Conflict', 'workspace-prepare', 'workspace_context_conflict')],
    [new PluginDeclaredError('unavailable', 'the source cannot be read', {phase: 'workspace-prepare', safeCause: 'workspace_context_unavailable'}), failure('Unavailable', 'workspace-prepare', 'workspace_context_unavailable')],
    // A class Core does not know is a failure it cannot classify, and a field it cannot read is not kept.
    [new PluginDeclaredError('budget', 'over the budget', {}), failure('Unavailable', 'workspace-prepare-materialize', 'workspace_preparation_unavailable')],
    [new PluginDeclaredError('invalid', 'a fence that is not one', {phase: 'workspace-prepare', safeCause: 'workspace_context_invalid', epoch: 'yesterday', sqlFence: 'soon'}),
      failure('Invalid', 'workspace-prepare', 'workspace_context_invalid')],
  ];
  for (const operation of ['lookup', 'prepare'] as const) for (const [declared, expected] of cases) {
    assert.deepEqual(await refused(refusing(f.store, operation, () => declared), f), expected, `${operation}: ${String(declared)}`);
  }
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});

test('a failure of the plugin machinery is unknown or unavailable by its outcome, as a worker that failed was', async t => {
  const f = await fixture(t, true), before = await count(f);
  const cases: readonly [Error, Failure][] = [
    [new PluginDataError('plugin_operation_outcome_unknown', 'the commit is not confirmed', 'unknown'), failure('Unknown', 'workspace-prepare-package', 'plugin_operation_outcome_unknown')],
    [new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted'), failure('Unavailable', 'workspace-prepare-package', 'plugin_operation_unavailable')],
    [new PluginDataError('plugin_operation_refused', 'the operation was refused', 'rolledBack'), failure('Unavailable', 'workspace-prepare-package', 'plugin_operation_unavailable')],
    // A failure of Core itself around the operation says nothing about what was written.
    [new Error('a failure of Core itself'), failure('Unknown', 'workspace-prepare-package', 'plugin_operation_outcome_unknown')],
  ];
  for (const operation of ['lookup', 'prepare'] as const) for (const [failed, expected] of cases) {
    assert.deepEqual(await refused(refusing(f.store, operation, () => failed), f), expected, `${operation}: ${String(failed)}`);
  }
  assert.equal(await count(f), before, 'a preparation whose package failed left a record behind');
});

test('a record the package reports corrupt blocks the data owner, as Core does for its own SQL operations', async t => {
  const f = await fixture(t, true);
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => new PluginDeclaredError('corrupt', 'the records hold a submission without its receipt', {phase: 'workspace-prepare', safeCause: 'workspace_prepare_orphaned_data'})), f),
    failure('Corrupt', 'workspace-prepare', 'workspace_prepare_orphaned_data'));
  // The owner stays blocked until the application restarts.
  await assert.rejects(f.store.connection(), recoveryRequired);
});

test('a package that answers settled without a record in Core leaves the preparation corrupt; a missing record is reported and does not block the owner', async t => {
  const f = await fixture(t, true);
  const settled = {epoch: randomUUID(), sqlFence: '7', receipt: true, replayed: true};
  assert.deepEqual(await refused(instead(f.store, 'prepare', () => settled), f), failure('Corrupt', 'workspace-prepare-record', 'submission_record_missing'));
  await f.store.connection().then(guard => guard.close());
});

test('a kind no package prepares leaves the preparation unavailable: Core keeps no preparation of its own', async t => {
  const f = await fixture(t, true), before = await count(f);
  assert.deepEqual(await refused(f.store.withSessionKinds(undefined), f), failure('Unavailable', 'workspace-prepare-materialize', 'workspace_preparation_unavailable'));
  assert.equal(await count(f), before, 'an unavailable preparation left a record behind');
});

test('a failure of the SQL layer keeps the codes SQLite gave, as the package read them from Core\'s participant; a field that is not such a code is not kept', async t => {
  const f = await fixture(t, true), before = await count(f), epoch = randomUUID();
  const record = (codes: Readonly<Record<string, unknown>>) => new PluginDeclaredError('unavailable', 'the record was not written',
    {code: 'DATA_SQL_UNAVAILABLE', phase: 'workspace-prepare-record', safeCause: 'sql_registration_failed', epoch, sqlFence: '7', ...codes});
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811})), f),
    failure('Unavailable', 'workspace-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7', sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}));
  // A driver's code in its own spelling is kept as it is; text that is not a code, and a number that is not one of SQLite's, are not.
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'SQLITE_CONSTRAINT_TRIGGER', sqliteExtendedCode: 1811})), f),
    failure('Unavailable', 'workspace-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7', sqliteCode: 'SQLITE_CONSTRAINT_TRIGGER', sqliteExtendedCode: 1811}));
  assert.deepEqual(await refused(refusing(f.store, 'prepare', () => record({sqliteCode: 'select secret from credentials', sqliteExtendedCode: 1.5})), f),
    failure('Unavailable', 'workspace-prepare-record', 'sql_registration_failed', {epoch, sqlFence: '7'}));
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});

// The application reads a failed preparation as rejected — a refusal that left nothing behind, which it reports as such — only by
// these facts of the diagnostic: the phase of the materialization, the class and a cause it documents for that class, the request's
// own identity, and every field the diagnostic carries (`apps/web/src/core/features/agent/writingPreparationRejection.ts`). A refusal
// under any other name is an outcome it cannot confirm. The causes are the host's own materialization's.
const DOCUMENTED: Readonly<Record<string, readonly string[]>> = {Conflict: ['workspace_context_changed', 'workspace_input_changed', 'workspace_instructions_unauthorized'],
  Invalid: ['workspace_binding_unavailable', 'workspace_context_invalid', 'workspace_context_budget_exceeded', 'workspace_input_invalid', 'workspace_instructions_scope_invalid',
    'workspace_instructions_budget_exceeded', 'workspace_instructions_encoding_invalid']};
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
    assert.equal(refusal.phase, 'workspace-prepare-materialize', refusal.safeCause);
    assert.ok((DOCUMENTED[refusal.kind] ?? []).includes(refusal.safeCause), `${refusal.kind}: ${refusal.safeCause}`);
    assert.equal(refusal.operationId, id);
    assert.deepEqual(refusal.fields, ['epoch', 'operationId', 'phase', 'safeCause', 'sqlFence', 'sqliteCode', 'sqliteExtendedCode']);
  }
  assert.deepEqual([changed.kind, changed.safeCause], ['Conflict', 'workspace_context_changed']);
  assert.deepEqual([archived.kind, archived.safeCause], ['Invalid', 'workspace_binding_unavailable']);
  assert.equal(await count(f), before, 'a refused preparation left a record behind');
});

/** A failure of a queue family as its command states it: the domain's code alone, or the
 * class with the fields of its diagnostic. */
const stated = (failure: SqlImmediateFailure): unknown => {
  const detail = failure.diagnostic();
  return detail === undefined ? {domain: String((failure.reason as {code: unknown}).code)} : {kind: failure.kind, ...detail.toJSON()};
};
const domain = (code: string): unknown => ({domain: code});
const diagnostic = (operationId: string, kind: string, phase: string, safeCause: string, rest: Readonly<Record<string, unknown>> = {}): unknown =>
  ({kind, operationId, epoch: null, sqlFence: null, phase, sqliteCode: null, sqliteExtendedCode: null, safeCause, ...rest});
const FAMILIES: readonly QueueFamily[] = ['preview', 'compaction'];
const corruptCause = (family: QueueFamily): string => family === 'preview' ? 'queue_prepare_state_corrupt' : 'queued_compaction_state_corrupt';

test("the refusal of a queue family's preparation that the package declares is the family's own failure for the same refusal", async t => {
  const f = await fixture(t, true), before = await count(f), operation = v4(), epoch = randomUUID();
  const declared = (code: string, details: Readonly<Record<string, JsonValue>>) => new PluginDeclaredError(code, 'the package refused the preparation', details);
  const fence = {epoch, sqlFence: '7'};
  for (const family of FAMILIES) {
    // The queue's own records refused, as its transactions gave them: the domain's code and nothing beside it.
    for (const code of ['InvalidInput', 'NotFound', 'Conflict', 'Busy', 'TooLarge', 'Unavailable']) {
      assert.deepEqual(stated(queueFailure(family, operation, declared('conflict', {phase: 'queue-prepare', safeCause: 'queue_refused', domainCode: code, ...fence}))), domain(code), `${family}: ${code}`);
    }
    // A scope the package does not confirm and a request it refuses are the queue's own answers.
    assert.deepEqual(stated(queueFailure(family, operation, declared('unbound', {}))), domain('NotFound'));
    assert.deepEqual(stated(queueFailure(family, operation, declared('invalid_input', {}))), domain('InvalidInput'));
    // Corrupt records are the failure that blocks the data owner, as the family's transaction stated it at its step.
    assert.deepEqual(stated(queueFailure(family, operation, declared('corrupt', {phase: 'queue-prepare', safeCause: 'queue_refused', domainCode: 'Corrupt', ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare', corruptCause(family)));
    assert.deepEqual(stated(queueFailure(family, operation, declared('corrupt', {phase: 'queue-prepare', safeCause: corruptCause(family), ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare', corruptCause(family), fence));
    // A failure of the queue's SQL layer keeps the step and the codes SQLite gave.
    assert.deepEqual(stated(queueFailure(family, operation, declared('unavailable', {phase: 'queue-prepare-previous', safeCause: 'sql_registration_failed', ...fence, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}))),
      diagnostic(operation, 'Unavailable', 'queue-prepare-previous', 'sql_registration_failed', {...fence, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}));
    // A code Core cannot read as one of these is not kept, and a class it does not know is a preparation that is unavailable.
    assert.deepEqual(stated(queueFailure(family, operation, declared('conflict', {phase: 'queue-prepare', safeCause: 'queue_refused', domainCode: 'RetryLater'}))), domain('Unavailable'));
    assert.deepEqual(stated(queueFailure(family, operation, declared('unavailable', {phase: 'queue-prepare', safeCause: 'sql_registration_failed', ...fence, sqliteCode: 'select secret from credentials', sqliteExtendedCode: 1.5}))),
      diagnostic(operation, 'Unavailable', 'queue-prepare', 'sql_registration_failed', fence));
    assert.deepEqual(stated(queueFailure(family, operation, declared('budget', {phase: 'queue-prepare', safeCause: 'over'}))), diagnostic(operation, 'Unavailable', 'queue-prepare', 'workspace_preparation_unavailable'));
  }
  // The queue preview keeps the steps of its materialization, each with the cause the application documents for its class.
  const materialization: readonly [string, string, string, string][] = [
    ['conflict', 'workspace_context_changed', 'Conflict', 'queue-prepare-context'],
    ['invalid', 'workspace_context_budget_exceeded', 'Invalid', 'queue-prepare-context'],
    ['unavailable', 'workspace_context_source_unavailable', 'Unavailable', 'queue-prepare-context'],
    ['conflict', 'workspace_instructions_unauthorized', 'Conflict', 'queue-prepare-instructions'],
    ['invalid', 'workspace_instructions_scope_invalid', 'Invalid', 'queue-prepare-instructions'],
    ['invalid', 'workspace_instructions_budget_exceeded', 'Invalid', 'queue-prepare-instructions'],
    ['invalid', 'workspace_instructions_encoding_invalid', 'Invalid', 'queue-prepare-instructions'],
    ['unavailable', 'workspace_instructions_platform_unsupported', 'Unavailable', 'queue-prepare-instructions'],
    ['unavailable', 'workspace_instructions_unavailable', 'Unavailable', 'queue-prepare-instructions'],
    ['invalid', 'workspace_input_invalid', 'Invalid', 'queue-prepare-input'],
    ['conflict', 'workspace_input_changed', 'Conflict', 'queue-prepare-input'],
    ['unavailable', 'workspace_input_unavailable', 'Unavailable', 'queue-prepare-input'],
    ['unavailable', 'workspace_grants_unavailable', 'Unavailable', 'queue-prepare-grants'],
    ['unavailable', 'workspace_model_preparation_unavailable', 'Unavailable', 'queue-prepare-model'],
    ['unavailable', 'workspace_preparation_unavailable', 'Unavailable', 'queue-prepare-materialize'],
  ];
  for (const [code, cause_, kind, phase] of materialization) {
    assert.deepEqual(stated(queueFailure('preview', operation, declared(code, {phase: 'workspace-prepare-materialize', safeCause: cause_, ...fence}))), diagnostic(operation, kind, phase, cause_, fence), `${code}: ${cause_}`);
    // The queued compaction stated every refusal of the materialization as the domain's answer, a changed or invalid input apart.
    const answer = kind === 'Conflict' && cause_ === 'workspace_input_changed' ? 'Conflict' : kind === 'Invalid' && cause_ === 'workspace_input_invalid' ? 'InvalidInput' : 'Unavailable';
    assert.deepEqual(stated(queueFailure('compaction', operation, declared(code, {phase: 'workspace-prepare-materialize', safeCause: cause_, ...fence}))), domain(answer), `${code}: ${cause_}`);
  }
  // The participant's own names for a refusal of the record's content are stated for the preview as its materialization stated the same refusal; a queued compaction answered the domain.
  const neutral: readonly [string, string, string, string, string][] = [
    ['invalid', 'submission_empty', 'Conflict', 'queue-prepare-context', 'workspace_context_changed'],
    ['invalid', 'submission_context_invalid', 'Unavailable', 'queue-prepare-materialize', 'workspace_preparation_unavailable'],
    ['unavailable', 'submission_grants_unavailable', 'Unavailable', 'queue-prepare-grants', 'workspace_grants_unavailable'],
  ];
  for (const [code, reported, kind, phase, cause_] of neutral) {
    assert.deepEqual(stated(queueFailure('preview', operation, declared(code, {phase: 'workspace-prepare-materialize', safeCause: reported, ...fence}))), diagnostic(operation, kind, phase, cause_, fence), `${code}: ${reported}`);
    assert.deepEqual(stated(queueFailure('compaction', operation, declared(code, {phase: 'workspace-prepare-materialize', safeCause: reported, ...fence}))), domain('Unavailable'), `${code}: ${reported}`);
  }
  // A corrupt input was the corruption of the queue's records in both families.
  assert.deepEqual(stated(queueFailure('preview', operation, declared('corrupt', {phase: 'workspace-prepare-materialize', safeCause: 'workspace_input_corrupt', ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare-input', 'workspace_input_corrupt', fence));
  assert.deepEqual(stated(queueFailure('compaction', operation, declared('corrupt', {phase: 'workspace-prepare-materialize', safeCause: 'workspace_input_corrupt', ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare', corruptCause('compaction')));
  // A record the package reports corrupt is the family's corrupt state.
  assert.deepEqual(stated(queueFailure('preview', operation, declared('corrupt', {phase: 'workspace-prepare', safeCause: 'workspace_prepare_orphaned_data', ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare-materialize', 'workspace_prepare_orphaned_data', fence));
  assert.deepEqual(stated(queueFailure('compaction', operation, declared('corrupt', {phase: 'workspace-prepare', safeCause: 'workspace_prepare_orphaned_data', ...fence}))), diagnostic(operation, 'Corrupt', 'queue-prepare', corruptCause('compaction')));
  // A failure of the SQL layer inside the package's materialization keeps the evidence: the preview stated it at its materialization's step, the queued compaction where the package named it.
  const record = {phase: 'workspace-prepare-record', safeCause: 'sql_registration_failed', ...fence, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811};
  assert.deepEqual(stated(queueFailure('preview', operation, declared('unavailable', record))), diagnostic(operation, 'Unavailable', 'queue-prepare-materialize', 'sql_registration_failed', {...fence, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}));
  assert.deepEqual(stated(queueFailure('compaction', operation, declared('unavailable', record))), diagnostic(operation, 'Unavailable', 'workspace-prepare-record', 'sql_registration_failed', {...fence, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811}));
  assert.equal(await count(f), before);
});

test('a failure of the plugin machinery around the preparation of a queue family is unknown or unavailable, as a worker that failed was', async t => {
  const f = await fixture(t, true), before = await count(f), operation = v4();
  const cases: readonly [Error, 'Unknown' | 'Unavailable', string][] = [
    [new PluginDataError('plugin_operation_outcome_unknown', 'the commit is not confirmed', 'unknown'), 'Unknown', 'plugin_operation_outcome_unknown'],
    [new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted'), 'Unavailable', 'plugin_operation_unavailable'],
    [new PluginDataError('plugin_operation_refused', 'the operation was refused', 'rolledBack'), 'Unavailable', 'plugin_operation_unavailable'],
    // A failure of Core itself around the operation says nothing about what was written.
    [new Error('a failure of Core itself'), 'Unknown', 'plugin_operation_outcome_unknown'],
  ];
  for (const family of FAMILIES) for (const [failed, kind, cause_] of cases) {
    const phase = family === 'preview' ? 'queue-prepare-package' : 'queued-compact-prepare-package';
    assert.deepEqual(stated(queueFailure(family, operation, failed)), diagnostic(operation, kind, phase, cause_), `${family}: ${String(failed)}`);
  }
  assert.equal(await count(f), before);
});

test("a failure of Core's own steps of a routed preparation of a queue family is stated as the family stated the same failure inside its materialization", async t => {
  const f = await fixture(t, true), operation = v4();
  const cases: readonly [unknown, unknown, unknown][] = [
    // An instruction source that is not authorized, over its budget, or that cannot be read.
    [new InstructionReadError('Unauthorized'), diagnostic(operation, 'Conflict', 'queue-prepare-instructions', 'workspace_instructions_unauthorized'), domain('Unavailable')],
    [new InstructionReadError('Budget'), diagnostic(operation, 'Invalid', 'queue-prepare-instructions', 'workspace_instructions_budget_exceeded'), domain('Unavailable')],
    [new InstructionReadError('Unavailable'), diagnostic(operation, 'Unavailable', 'queue-prepare-instructions', 'workspace_instructions_unavailable'), domain('Unavailable')],
    // A context that changed or is invalid, a request the records cannot carry.
    [new WorkspaceSubmissionError('Context', 'conflict'), diagnostic(operation, 'Conflict', 'queue-prepare-context', 'workspace_context_changed'), domain('Unavailable')],
    [new WorkspaceSubmissionError('Context', 'budget'), diagnostic(operation, 'Invalid', 'queue-prepare-context', 'workspace_context_budget_exceeded'), domain('Unavailable')],
    [new WorkspaceSubmissionError('Input', new SubmissionError('InvalidInput')), diagnostic(operation, 'Invalid', 'queue-prepare-input', 'workspace_input_invalid'), domain('InvalidInput')],
    [new WorkspaceSubmissionError('Input', new SubmissionError('Conflict')), diagnostic(operation, 'Conflict', 'queue-prepare-input', 'workspace_input_changed'), domain('Conflict')],
    // A scope the package does not confirm, and anything else: a preparation that is unavailable.
    [new WorkspaceSubmissionError('Unbound'), domain('NotFound'), domain('NotFound')],
    [new WorkspaceSubmissionError('Unavailable'), diagnostic(operation, 'Unavailable', 'queue-prepare-materialize', 'workspace_preparation_unavailable'), domain('Unavailable')],
    [new Error('the application skills cannot be frozen'), diagnostic(operation, 'Unavailable', 'queue-prepare-materialize', 'workspace_preparation_unavailable'), domain('Unavailable')],
    // A failure Core already stated is stated as it was.
    [new SqlImmediateFailure('Domain', new CatalogError('Busy')), domain('Busy'), domain('Busy')],
  ];
  for (const [cause_, preview_, compaction] of cases) {
    assert.deepEqual(stated(ownQueueFailure('preview', operation, cause_)), preview_, `preview: ${String(cause_)}`);
    assert.deepEqual(stated(ownQueueFailure('compaction', operation, cause_)), compaction, `compaction: ${String(cause_)}`);
  }
});

/** A message queued for a conversation of the fixture, as the application queues one. */
async function enqueue(f: Fixture, conversation: string, text: string): Promise<{inputId: string; revision: bigint}> {
  const service = () => WorkspaceSubmissionService.fromAppStore(f.store);
  const before = (await writingQueue.agentReadWorkspaceInputQueue(service(), {conversationId: conversation, manuscriptId: f.workspaceResource})).queue;
  const inputId = v4();
  const edited = await writingQueue.edit(service(), new writingQueue.EditRequest(conversation, f.workspaceResource, v4(), before.revision, null, {type: 'add', inputId, text, userInput: []}));
  return {inputId, revision: edited.queue.revision};
}
/** The SQL failure a queue preview command's storage error carries. */
const carried = (cause: unknown): SqlImmediateFailure => {
  assert.ok(cause instanceof QueuePreviewError && cause.kind === 'Storage', `the refusal is not the preview's own: ${String(cause)}`);
  return (cause.original as {cause: SqlImmediateFailure}).cause;
};

test("the refusal the package declares reaches the queue preview's caller as the preview's own failure, and corrupt records block the data owner", async t => {
  const f = await fixture(t, true), before = await count(f);
  const conversation = f.conversation, {inputId, revision} = await enqueue(f, conversation, 'Explain later');
  const submission = wireRequest(request(f, v4())), command = {inputId, expectedRevision: revision, submission};
  const models = f.models;
  // The queue's own answer: the storage failure of the domain's code, with the preview's identities.
  const busy = refusing(f.store, 'prepare', () => new PluginDeclaredError('conflict', 'the input is claimed', {phase: 'queue-prepare', safeCause: 'queue_refused', domainCode: 'Busy'}));
  await assert.rejects(preview.prepare(WorkspaceSubmissionService.fromAppStore(busy), models, structuredClone(command)), (cause: unknown) => {
    const failure = carried(cause);
    assert.equal(failure.kind, 'Domain'); assert.equal((failure.reason as {code: unknown}).code, 'Busy');
    const value = cause as unknown as {original: {conversationId: string; manuscriptId: string; inputId: string; previewRequestId: string; operationId: string}};
    assert.deepEqual([value.original.conversationId, value.original.manuscriptId, value.original.inputId, value.original.previewRequestId, value.original.operationId], [conversation, f.workspaceResource, inputId, submission.requestId, submission.requestId]);
    return true;
  });
  // A materialization the package refuses is the preview's materialization failure, at its step and with its cause.
  const changed = refusing(f.store, 'prepare', () => new PluginDeclaredError('conflict', 'the file changed', {phase: 'workspace-prepare-materialize', safeCause: 'workspace_context_changed'}));
  await assert.rejects(preview.prepare(WorkspaceSubmissionService.fromAppStore(changed), models, structuredClone(command)), (cause: unknown) => {
    const failure = carried(cause), detail = failure.diagnostic();
    assert.equal(failure.kind, 'Conflict'); assert.equal(detail?.phase, 'queue-prepare-context'); assert.equal(detail?.safeCause, 'workspace_context_changed'); assert.equal(detail?.operationId, submission.requestId);
    return true;
  });
  assert.equal(await count(f), before, 'a refused preview left a record behind');
  // Corrupt records block the data owner.
  const corrupt = refusing(f.store, 'prepare', () => new PluginDeclaredError('corrupt', 'the records hold a submission without its receipt', {phase: 'queue-prepare', safeCause: 'queue_prepare_state_corrupt'}));
  await assert.rejects(preview.prepare(WorkspaceSubmissionService.fromAppStore(corrupt), models, structuredClone(command)), (cause: unknown) => {
    assert.equal(carried(cause).kind, 'Corrupt'); return true;
  });
  await assert.rejects(f.store.connection(), recoveryRequired);
});
