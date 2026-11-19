import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {BootstrapOutcome} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {BootstrapProblem, BootstrapFailure} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {MutationProblem, MutationFailure, MutationFailureSerde} from '../../src/runtime-plugins/literature-nal-mutation/outcome.mts';
import {AnnotationProblem, AnnotationFailure, AnnotationFailureSerde} from '../../src/runtime-plugins/literature-nal-annotation/outcome.mts';
import {CaptureError} from '../../src/runtime-plugins/literature-nal-bootstrap/error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {NotesError} from '../../src/notes/error.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {NativeHost} from '../../src/runtime-plugins/native/transport.mts';
import * as bootstrap from '../../src/runtime-plugins/literature-trace/service/nal-bootstrap/errors.mts';
import * as mutation from '../../src/runtime-plugins/literature-trace/service/nal-mutation/errors.mts';
import * as annotation from '../../src/runtime-plugins/literature-trace/service/nal-annotation/errors.mts';
import {allocate} from '../../src/runtime-plugins/literature-trace/service/nal-bootstrap/identities.mts';
import type {BootstrapSourceV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {fixture} from './duplicate-read-policies-fixture.mts';

const decoder = new TextDecoder();
function json(error: NativeHostError): string {return decoder.decode(NativeHostErrorSerde.encode(error));}
function data(): PluginDataError {
  const value = new PluginDataError('plugin_data_sql_failed', 'safe resource failure', 'fixture-package', 'fixture.resource', 1, 'read');
  value.safeCause = 'SQLITE_AUTH'; value.sqliteCode = 'SQLITE_AUTH'; value.sqliteExtendedCode = 23;
  return value;
}
function startup(): BootstrapProblem {return BootstrapProblem.capture('legacyHeader', 'network', new CaptureError('data', data()));}
async function rejected(action: () => Promise<unknown>): Promise<unknown> {
  try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');
}

for (const kind of ['Unavailable', 'Pair', 'Sql', 'Log', 'Admission'] as const) {
  for (const [name, owner, field, phase, prefix] of [
    ['bootstrap', bootstrap.owner, 'bootstrapProblem', 'legacyHeader', '关系'],
    ['mutation', mutation.owner, 'mutationProblem', 'startup', '关系'],
    ['annotation', annotation.owner, 'annotationProblem', 'startup', '笔记'],
  ] as const) test(`${name} owner maps actual ${kind} without exposing its payload`, () => {
    const original = new DataError(kind, 'PRIVATE_SYNTHETIC_DETAIL', new Error('PRIVATE_SYNTHETIC_CAUSE'));
    const error = owner(original), problem = error[field];
    assert.ok(error instanceof NativeHostError); assert.ok(problem);
    assert.equal(error.pluginId, NativeProfile.pluginId(NativeProfile.NoteTraceDecision));
    assert.equal(error.code, 'storage_error'); assert.equal(error.message, `${prefix}存储暂时不可用：${original.code}`);
    assert.equal(problem.phase, phase);
    assert.equal(problem.cause.kind, kind === 'Sql' ? 'database' : 'owner');
    if (problem.cause.kind === 'owner') assert.equal(problem.cause.diagnostic, original.code);
    const body = json(error); assert.equal(body.includes('PRIVATE_SYNTHETIC'), false);
    assert.equal(body.includes('Outcome'), false); assert.equal(body.includes('RollbackError'), false);
  });
}

test('nested runtime owners provide inherited startup and annotation display and codes', () => {
  const original = BootstrapProblem.binding('legacyHeader', 'fixed-binding');
  const nested = new AnnotationProblem('startup', {kind: 'startup', diagnostic: original});
  const linked = new MutationProblem('link', {kind: 'link', diagnostic: nested});
  const direct = new MutationProblem('startup', {kind: 'startup', diagnostic: original});
  for (const value of [nested, linked, direct]) {
    assert.equal(value.code(), original.code()); assert.equal(String(value), original.toString());
  }
  assert.equal(nested.cause.kind, 'startup'); assert.equal(linked.cause.kind, 'link');
  assert.equal(json(mutation.failure(new MutationFailure(linked, {status: 'notStarted'}))).includes('fixed-binding'), true);
});

test('mutation rejection and committed annotation use their actual SDK codecs', () => {
  const failure = new MutationFailure(MutationProblem.rejected('mutation', 'productArity'), {status: 'rolledBack'});
  assert.equal(failure.problem.code(), 'invalid_input'); assert.equal(String(failure), '乘积需要 2–16 个有序词项');
  const bytes = encodeJsonValue(failure.toJSON()); assert.deepEqual(MutationFailureSerde.encode(MutationFailureSerde.decode(bytes)), bytes);
  const value = {id: 'annotation', targetKind: 'concept', targetId: 'concept', notePageId: 'note'};
  const committed = new AnnotationFailure(AnnotationProblem.rejected('validation', 'invalidRequest'), {status: 'committed', annotation: value});
  const encoded = encodeJsonValue(committed.toJSON()); assert.deepEqual(AnnotationFailureSerde.encode(AnnotationFailureSerde.decode(encoded)), encoded);
  const native = annotation.failure(committed); assert.deepEqual(native.annotationOutcome, {status: 'committed', annotation: value});
  assert.equal(json(native).includes('"annotation":{"id":"annotation"'), true);
  assert.equal(json(native).includes('"revision"'), false);
});

test('projection retains the original data owner, integer fields and non-enumerable serializer', () => {
  const owned = data(), problem = new MutationProblem('mutation', {kind: 'data', diagnostic: owned});
  const error = mutation.failure(new MutationFailure(problem, {status: 'unknown', observedRevision: 9007199254740993n}));
  assert.equal(error.code, 'storage_error'); assert.equal(error.message, '关系修改提交或回滚结果未知，禁止自动重试。');
  assert.equal(Object.getOwnPropertyDescriptor(error.mutationProblem, 'toJSON')?.enumerable, false);
  assert.equal(json(error).includes('"resourceVersion":1,'), true);
  assert.equal(json(error).includes('"sqliteExtendedCode":23'), true);
  assert.equal(json(error).includes('"sqliteExtendedCode":23.0'), false);
  assert.equal(json(error).includes('"observedRevision":9007199254740993'), true);
  owned.safeCause = 'SQLITE_BUSY'; assert.equal(json(error).includes('SQLITE_BUSY'), true);
  assert.ok(problem.cause.kind === 'data'); assert.equal(problem.cause.diagnostic, owned);
});

test('unknown results preserve the original different optional-field contracts', () => {
  const b = bootstrap.unknown('safe unknown'), m = mutation.unknown('safe unknown'), a = annotation.unknown('safe unknown');
  assert.equal(json(b).includes('"bootstrapOutcome":{"status":"unknown"}'), true);
  // Unlike BootstrapOutcome, the original MutationOutcome Option has no skip_serializing_if.
  assert.equal(json(m).includes('"mutationOutcome":{"status":"unknown","observedRevision":null}'), true);
  assert.equal(json(a).includes('"annotationOutcome":{"status":"unknown"}'), true);
  for (const error of [b, m, a]) {
    assert.equal(error.code, 'storage_error'); assert.equal(json(error).includes('"revision"'), false);
    assert.equal(json(error).includes('Problem'), false);
  }
});

for (const outcome of [
  {status: 'notStarted'}, {status: 'rolledBack'}, {status: 'committed', revision: 17n},
  {status: 'unknown', observedRevision: 19n},
] satisfies BootstrapOutcome[]) test(`bootstrap ${outcome.status} maps into mutation and annotation capture without a false receipt`, () => {
  const original = new BootstrapFailure(BootstrapProblem.binding('finalLoad', 'fixed-binding'), outcome);
  const b = bootstrap.failure(original), m = mutation.capture(original), a = annotation.capture(original);
  assert.deepEqual(b.bootstrapOutcome, outcome);
  const expected = outcome.status === 'notStarted' || outcome.status === 'rolledBack' ? 'notStarted' : 'unknown';
  assert.equal(m.mutationOutcome?.status, expected); assert.equal(a.annotationOutcome?.status, expected);
  assert.equal(m.code, expected === 'unknown' ? 'storage_error' : 'plugin_host_response_mismatch');
  assert.equal(a.code, m.code); assert.equal(json(m).includes('"revision"'), false); assert.equal(json(a).includes('"revision"'), false);
  assert.ok(m.mutationProblem?.cause.kind === 'startup'); assert.ok(a.annotationProblem?.cause.kind === 'startup');
  assert.deepEqual(m.mutationProblem.cause.diagnostic, a.annotationProblem.cause.diagnostic);
});

test('actual SQLite rollback diagnostics expose integer codes and retain private causes only in memory', async t => {
  const f = await fixture(t);
  await f.db.exec("CREATE TABLE synthetic_private(value TEXT); CREATE TRIGGER synthetic_abort BEFORE INSERT ON synthetic_private BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_TRIGGER'); END;");
  const cause = await rejected(() => f.db.exec("INSERT INTO synthetic_private VALUES('synthetic')")); assert.ok(cause instanceof Error);
  const rollback = SafeDatabaseError.sql('rollback', cause); assert.ok(rollback.originalSqlFailure);
  assert.equal(rollback.sqliteExtendedCode, 1811);
  for (const error of [
    bootstrap.failure(new BootstrapFailure(startup(), {status: 'unknown', observedRevision: null}, rollback)),
    mutation.failure(new MutationFailure(MutationProblem.binding('commit', 'fixed-binding'), {status: 'unknown', observedRevision: null}, rollback)),
    annotation.failure(new AnnotationFailure(AnnotationProblem.binding('commit', 'fixed-binding'), {status: 'unknown'}, rollback)),
  ]) {
    const body = json(error); assert.equal(body.includes('PRIVATE_SYNTHETIC_TRIGGER'), false);
    assert.equal(body.includes('originalSqlFailure'), false); assert.equal(body.includes('"sqliteExtendedCode":1811'), true);
    assert.equal(body.includes('"sqliteExtendedCode":1811.0'), false);
    assert.equal(body.includes('"phase":"rollback"'), true);
  }
  assert.equal(rollback.originalSqlFailure.message().includes('PRIVATE_SYNTHETIC_TRIGGER'), true);
});

test('original note error classification retains only bounded safe causes', () => {
  for (const [error, expectedCode, expectedCause] of [
    [new NotesError('InvalidInput', '笔记标题过长'), 'invalid_input', '笔记标题过长'],
    [new NotesError('InvalidInput', 'PRIVATE_SYNTHETIC_TITLE'), 'invalid_input', 'core_note_invalid_input'],
    [NotesError.fromIo(new Error('PRIVATE_SYNTHETIC_PATH')), 'note_create_failed', 'core_note_writer_failed'],
    [NotesError.fromDatabase(new Error('PRIVATE_SYNTHETIC_SQL')), 'storage_error', 'sqlite_operation_failed'],
  ] as const) {
    const problem = AnnotationProblem.note(error); assert.ok(problem.cause.kind === 'noteCreation');
    assert.equal(problem.cause.diagnostic.code, expectedCode); assert.equal(problem.cause.diagnostic.safeCause, expectedCause);
    assert.equal(problem.code(), 'invalid_input'); assert.equal(String(problem), '笔记创建失败，请重试');
    const body = json(annotation.failure(new AnnotationFailure(problem, {status: 'notStarted'})));
    assert.equal(body.includes('PRIVATE_SYNTHETIC'), false);
    assert.equal(body.includes('"database"'), error.kind === 'Database');
  }
});

test('mutation and annotation derived clones deeply preserve original nested owners', () => {
  const nested = new AnnotationProblem('startup', {kind: 'startup', diagnostic: startup()});
  const original = new MutationProblem('link', {kind: 'link', diagnostic: nested}), copy = original.clone();
  assert.notEqual(copy, original); assert.ok(copy.cause.kind === 'link'); assert.notEqual(copy.cause.diagnostic, nested);
  const child = copy.cause.diagnostic; assert.ok(child.cause.kind === 'startup');
  assert.ok(nested.cause.kind === 'startup'); assert.notEqual(child.cause.diagnostic, nested.cause.diagnostic);
  const captured = child.cause.diagnostic; assert.ok(captured.cause.kind === 'capture');
  assert.ok(captured.cause.diagnostic.diagnostic instanceof PluginDataError);
  const copiedData = captured.cause.diagnostic.diagnostic; copiedData.safeCause = 'changed copy';
  assert.equal(decoder.decode(encodeJsonValue(original.toJSON())).includes('changed copy'), false);
  assert.equal(decoder.decode(encodeJsonValue(copy.toJSON())).includes('changed copy'), true);
  const note = AnnotationProblem.note(NotesError.fromDatabase(new Error('PRIVATE_SYNTHETIC_SQL'))), noteCopy = note.clone();
  assert.ok(note.cause.kind === 'noteCreation'); assert.ok(noteCopy.cause.kind === 'noteCreation');
  assert.notEqual(note.cause.diagnostic, noteCopy.cause.diagnostic);
  assert.notEqual(note.cause.diagnostic.database, noteCopy.cause.diagnostic.database);
  assert.notEqual(note.cause.diagnostic.database?.originalSqlFailure, noteCopy.cause.diagnostic.database?.originalSqlFailure);
  const failure = new MutationFailure(original, {status: 'unknown', observedRevision: 9007199254740993n}, note.cause.diagnostic.database);
  const clonedFailure = failure.clone(); assert.notEqual(clonedFailure.problem, original);
  assert.notEqual(clonedFailure.outcome, failure.outcome); assert.notEqual(clonedFailure.rollbackError, failure.rollbackError);
  assert.notEqual(clonedFailure.rollbackError?.originalSqlFailure, failure.rollbackError?.originalSqlFailure);
  assert.deepEqual(encodeJsonValue(clonedFailure.toJSON()), encodeJsonValue(failure.toJSON()));
});

test('remaining derived-clone variants retain independent safe database and data owners', () => {
  const sql = SafeDatabaseError.sql('synthetic', new Error('PRIVATE_SYNTHETIC_SQL'));
  for (const problem of [
    new MutationProblem('mutation', {kind: 'data', diagnostic: data()}),
    new MutationProblem('mutation', {kind: 'database', diagnostic: sql}),
    MutationProblem.rejected('mutation', 'invalidStatementCount'),
    new MutationProblem('revisionCheck', {kind: 'conflict'}), MutationProblem.binding('mutation', 'fixed-binding'),
    new MutationProblem('begin', {kind: 'owner', diagnostic: 'owner_unavailable'}),
    new AnnotationProblem('linkLoad', {kind: 'data', diagnostic: data()}),
    new AnnotationProblem('linkLoad', {kind: 'database', diagnostic: sql}),
    AnnotationProblem.rejected('validation', 'targetMissing'), AnnotationProblem.binding('decision', 'fixed-binding'),
    new AnnotationProblem('decision', {kind: 'annotationSnapshotChanged'}),
    new AnnotationProblem('begin', {kind: 'owner', diagnostic: 'owner_unavailable'}),
  ]) {
    const copy = problem.clone(); assert.notEqual(copy, problem); assert.notEqual(copy.cause, problem.cause);
    assert.equal(copy.code(), problem.code()); assert.equal(String(copy), String(problem));
    assert.deepEqual(encodeJsonValue(copy.toJSON()), encodeJsonValue(problem.toJSON()));
    if ((problem.cause.kind === 'data' || problem.cause.kind === 'database') && (copy.cause.kind === 'data' || copy.cause.kind === 'database')) {
      assert.notEqual(copy.cause.diagnostic, problem.cause.diagnostic);
    }
  }
});

// Only the actual transport's pure identity method is exercised here. No Native process or package is launched.
function identityHost(request: string | null): NativeHost {
  const host: unknown = Object.create(NativeHost.prototype); assert.ok(host instanceof NativeHost);
  Object.defineProperties(host, {instanceId: {value: 'original-instance'}, lastRequestId: {value: request, writable: true}});
  return host;
}
test('actual requestIdentity binding and scope retain unrelated identities and clear only the old request', () => {
  const host = identityHost('original-request'); assert.deepEqual(host.requestIdentity(), ['original-instance', 'original-request']);
  for (const bind of [bootstrap.bind, mutation.bind, annotation.bind]) {
    const error = NativeHostError.new('safe-code', 'safe message'); error.operationId = 'original-operation';
    assert.equal(bind(host, error), error); assert.equal(error.instanceId, 'original-instance'); assert.equal(error.requestId, 'original-request');
    mutation.scopeRequest(error, ['other-instance', 'original-request']); assert.equal(error.requestId, 'original-request');
    mutation.scopeRequest(error, ['original-instance', 'other-request']); assert.equal(error.requestId, 'original-request');
    mutation.scopeRequest(error, null); assert.equal(error.requestId, 'original-request');
    mutation.scopeRequest(error, ['original-instance', 'original-request']); assert.equal(error.requestId, null);
    assert.equal(error.instanceId, 'original-instance'); assert.equal(error.operationId, 'original-operation');
    error.requestId = 'keep-request'; bind(identityHost(null), error); assert.equal(error.requestId, 'keep-request');
  }
});

for (const value of [undefined, Symbol('original unknown'), new Error('synthetic unwind')]) test(`unknown ${String(value)} preserves its exact task failure identity`, () => {
  for (const owner of [bootstrap.owner, mutation.owner, annotation.owner]) assert.throws(() => owner(value), cause => cause === value);
  for (const bind of [bootstrap.bind, mutation.bind, annotation.bind]) assert.throws(() => bind(identityHost('request'), value), cause => cause === value);
  assert.throws(() => mutation.scopeRequest(value, null), cause => cause === value);
});

test('codec and validation errors retain their original codes, phases and no outcome claims', () => {
  const error = mutation.codec(); assert.equal(error.code, 'plugin_host_input_invalid');
  assert.equal(error.mutationProblem?.phase, 'mutation'); assert.equal(error.mutationOutcome, null);
  const invalid = annotation.invalidRequest(); assert.equal(invalid.code, 'invalid_input');
  assert.equal(invalid.annotationProblem?.phase, 'validation'); assert.equal(invalid.annotationOutcome?.status, 'notStarted');
  assert.equal(json(invalid).includes('"annotationRollbackError"'), false);
});

test('bounded malformed raw identity DTO reaches original allocation diagnostics without large allocation', async t => {
  const f = await fixture(t), captured = await f.merge.bootstrap.captureSource(f.db);
  const source: BootstrapSourceV1 = captured.source;
  // This bypasses the public unsigned-count decoder deliberately: new Array(-1) fails immediately.
  const probes = {concepts: [], termKeys: [], statementCount: -1n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'skipped'} as const, earliestUnavailable: null, terminal: null};
  assert.throws(() => allocate(source, probes), cause => {
    assert.ok(cause instanceof NativeHostError); assert.equal(cause.code, 'storage_error');
    assert.ok(cause.bootstrapProblem?.cause.kind === 'owner');
    assert.equal(cause.bootstrapProblem.cause.diagnostic, 'identity_slot_allocation_failed');
    assert.equal(json(cause).includes('"bootstrapOutcome"'), false); return true;
  });
});
