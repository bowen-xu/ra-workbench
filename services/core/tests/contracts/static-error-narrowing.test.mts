import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AiError} from '../../src/ai/error.mts';
import {Failure, Flow, FailureCause} from '../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryError, BoundaryFailure, OwnedTransaction, settleWith, confirmWith} from '../../src/hbs-storage/boundary.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {Error as WorkspaceError} from '../../src/agent/writing-submission/workspace.mts';
import {Error as CommandError} from '../../src/agent/writing-workspace-commands.mts';
import {error as workspaceCommandError, sourceError} from '../../src/agent/writing-workspace-commands.mts';
import {error as applicationError} from '../../src/agent/writing-application-commands/native.mts';
import {WorkspaceError as BindingError} from '../../src/agent/repository/execution-workspaces.mts';
import {LeaseError} from '../../src/agent/workspace.mts';
import {WritingSubmissionError, WritingNativeError} from '../../src/agent/writing-submission.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {isJsonObject} from '@research-assistant/agent-core/primitives';

const ai = (value: unknown): value is AiError => value instanceof AiError;
const string = (value: unknown): value is string => typeof value === 'string';
function causes(): FailureCause[] {
  return [FailureCause.Original, FailureCause.SourceReadUnavailable,
    FailureCause.NativeRejection({packageKey: 'fixture', instanceId: 'instance', nativeRequestId: 'request'}),
    FailureCause.SourceData(new PluginDataError('fixture', 'safe', 'package', 'resource', 1, 'read')),
    FailureCause.SourceDatabase(SafeDatabaseError.sql('read', Object.assign(new Error('PRIVATE_SYNTHETIC_SQL'), {errno: 5})))] ;
}

test('static Flow narrowing preserves the exact original failure, error and source observations', () => {
  for (const cause of causes()) {
    const error = new AiError('TemporaryUnavailable'), failure = new Failure(error, cause), value: unknown = Flow.fail(failure);
    assert.ok(Flow.isStatic(value, ai)); const typed: AiError = value.intoStatic();
    assert.equal(typed, error); assert.equal(value.failure, failure); assert.equal(value.failure.cause, cause);
  }
});

test('static Flow narrowing supports the original string and both writing error owners', () => {
  const plain: unknown = Flow.original('original source failure'); assert.ok(Flow.isStatic(plain, string));
  const text: string = plain.intoStatic(); assert.equal(text, 'original source failure');
  const workspace = new WorkspaceError('Storage'), workspaceFlow: unknown = Flow.original(workspace);
  assert.ok(Flow.isStatic(workspaceFlow, (value): value is WorkspaceError => value instanceof WorkspaceError));
  const workspaceError: WorkspaceError = workspaceFlow.intoStatic(); assert.equal(workspaceError, workspace);
  const command = new CommandError('Conflict'), commandFlow: unknown = Flow.original(command);
  assert.ok(Flow.isStatic(commandFlow, (value): value is CommandError => value instanceof CommandError));
  const commandError: CommandError = commandFlow.intoStatic(); assert.equal(commandError, command);
});

test('a Need, foreign failure family or unrelated thrown value cannot become a static Flow', () => {
  const need = {kind: 'fixture'}, paused = Flow.need(need), wrong = Flow.original('wrong owner');
  for (const value of [paused, wrong, null, undefined, Symbol('unexpected'), new Error('unexpected'), {value: {kind: 'fail'}}, Object.create(Flow.prototype)]) assert.equal(Flow.isStatic(value, ai), false);
  assert.equal(paused.need, need); assert.equal(wrong.failure.error, 'wrong owner');
});

test('static BoundaryError narrowing preserves all original settlement and rollback evidence', () => {
  for (const outcome of ['notStarted', 'rolledBack', 'committed', 'unknown'] as const) for (const cause of causes()) {
    const error = new AiError('TemporaryUnavailable'), failure = new Failure(error, cause), rollback = SafeDatabaseError.invariant('fixture_rollback', 'rollback');
    const boundary = new BoundaryFailure(failure, 'write', outcome, rollback), value: unknown = BoundaryError.failure(boundary);
    assert.ok(BoundaryError.isStatic(value, ai)); const typed: AiError = value.intoStatic(); assert.equal(typed, error);
    assert.equal(value.failure, boundary); assert.equal(value.failure.failure, failure); assert.equal(value.failure.rollbackError, rollback);
    assert.equal(value.failure.outcome, outcome); assert.equal(value.failure.needsRecovery(), outcome === 'unknown');
  }
});

test('static BoundaryError narrowing keeps string errors while rejecting unrelated owners', () => {
  const failure = new BoundaryFailure(Failure.original('original source failure'), 'read', 'notStarted'), value: unknown = BoundaryError.failure(failure);
  assert.ok(BoundaryError.isStatic(value, string)); const text: string = value.intoStatic(); assert.equal(text, 'original source failure');
  for (const other of [value, null, undefined, Symbol('unexpected'), new Error('unexpected'), {kind: 'failure', detail: failure}, Object.create(BoundaryError.prototype)]) assert.equal(BoundaryError.isStatic(other, ai), false);
  assert.equal(value.failure, failure);
});

test('a real confirmed rollback remains a resumable pause after static narrowing rejects it', async () => {
  const db = await sqlite3.open(':memory:'), need = {kind: 'fixture'};
  try {
    await using tx = await OwnedTransaction.begin(db);
    const settled = await settleWith(tx, {ok: false, error: Flow.need<AiError, typeof need>(need)}, 'validation', true, false, AiError.fromDatabase, () => new AiError('TemporaryUnavailable'));
    let cause: unknown;
    try {confirmWith(db, settled, true, () => new AiError('TemporaryUnavailable'));} catch (error) {cause = error;}
    assert.equal(BoundaryError.isStatic(cause, ai), false); assert.ok(cause instanceof BoundaryError);
    assert.equal(cause.kind, 'pause'); assert.equal(cause.pause.need(), need); assert.equal(cause.pause.outcome(), 'rolledBack');
    assert.equal(db.inTransaction, false);
  } finally {await db.close();}
});

test('writing command errors retain every original binding and recovery classification', () => {
  for (const [cause, expected] of [
    [new WorkspaceError('NotFound'), 'NotFound'], [new WorkspaceError('RecoveryRequired'), 'RecoveryRequired'],
    [new WorkspaceError('Storage'), 'Unavailable'], [new WorkspaceError('Binding', new BindingError('Conflict')), 'Conflict'],
    [new WorkspaceError('Binding', new BindingError('Denied')), 'Denied'], [new WorkspaceError('Binding', new BindingError('Storage')), 'Unavailable'],
    [new WorkspaceError('Submission', new WritingSubmissionError('Unbound')), 'Denied'],
  ] as const) assert.equal(workspaceCommandError(cause).kind, expected);
  const conflict = new WorkspaceError('Lease', new LeaseError('Conflict'));
  assert.equal(applicationError(conflict).kind, 'Conflict'); assert.equal(workspaceCommandError(conflict).kind, 'Unavailable');
  assert.equal(applicationError(new WorkspaceError('Lease', new LeaseError('Busy'))).kind, 'Unavailable');
});

test('writing source errors retain the original Native owner and both request scopes', () => {
  const native = NativeHostError.forProfile(NativeProfile.WritingProjects, 'fixture_native', 'safe writing source').package('a'.repeat(64));
  native.instanceId = 'instance'; native.requestId = 'native-request';
  const submission = WritingSubmissionError.fromNative(native); assert.ok(submission.original instanceof WritingNativeError);
  const cause = new WorkspaceError('Submission', submission), error = sourceError(cause, 'conversation', 'manuscript', 'operation', workspaceCommandError);
  assert.equal(error.kind, 'Source'); assert.ok(error.original); assert.equal(error.original.original, submission.original);
  assert.deepEqual(error.original.identities, {conversationId: 'conversation', manuscriptId: 'manuscript', operationId: 'operation'});
  const wire = error.toJSON(); assert.ok(isJsonObject(wire)); assert.equal(wire.code, 'fixture_native');
  assert.equal(wire.requestId, 'native-request'); assert.equal(wire.operationId, 'operation'); assert.equal(wire.instanceId, 'instance');
});

test('writing source errors delegate known non-Native failures to the same fallback', () => {
  const cause = new WorkspaceError('Storage'); let observed: unknown;
  const error = sourceError(cause, 'conversation', 'manuscript', 'operation', value => {observed = value; return new CommandError('Busy');});
  assert.equal(observed, cause); assert.equal(error.kind, 'Busy');
});

test('unexpected writing exceptions and invalid nested owners propagate unchanged', () => {
  const sources = [null, undefined, Symbol('unexpected'), new Error('unexpected'), {kind: 'Lease', original: {code: 'Conflict'}}];
  const check = (body: () => unknown, original: unknown) => {
    let thrown = false; try {body();} catch (cause) {thrown = true; assert.equal(cause, original);} assert.equal(thrown, true);
  };
  for (const cause of sources) for (const convert of [workspaceCommandError, applicationError, (cause: unknown) => sourceError(cause, 'conversation', 'manuscript', 'operation', workspaceCommandError)]) check(() => convert(cause), cause);
  for (const cause of [new WorkspaceError('Binding', new Error('unexpected')), new WorkspaceError('Submission', new Error('unexpected'))]) check(() => workspaceCommandError(cause), cause);
  const lease = new WorkspaceError('Lease', {code: 'Conflict'}); check(() => applicationError(lease), lease);
  const native = new WorkspaceError('Submission', new WritingSubmissionError('Native', NativeHostError.new('fixture', 'safe')));
  check(() => sourceError(native, 'conversation', 'manuscript', 'operation', workspaceCommandError), native);
});
