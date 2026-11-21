import {object as requireJsonObject} from "../original/serde-value.mts";
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {KnowledgeRouteError} from '../../src/ai/knowledge-contracts.mts';
import {ResearchExportRouteError} from '../../src/app/research-export.mts';
import {Error as IndexError} from '../../src/runtime-plugins/literature-index/failure.mts';
import {native as workflowNative} from '../../src/runtime-plugins/literature-analysis/workflow-failure.mts';
import {technical} from '../../src/runtime-plugins/literature-trace/service/concept-capture.mts';
import {ImportJobsProgress} from '../../src/runtime-plugins/literature-import-jobs/failure.mts';
import {ConceptFailure} from '../../src/runtime-plugins/literature-concepts/failure.mts';
import {ReadingUnitFailure} from '../../src/runtime-plugins/literature-reading-units/failure.mts';
import {ReferenceFailure, ReferenceProgress} from '../../src/runtime-plugins/literature-reference-records/outcome.mts';
import {UndoProblem} from '../../src/runtime-plugins/literature-duplicate-undo/outcome.mts';
import * as duplicateReview from '../../src/runtime-plugins/literature-trace/service/duplicate-review/errors.mts';
import * as duplicateMerge from '../../src/runtime-plugins/literature-trace/service/duplicate-merge/errors.mts';
import * as duplicateUndo from '../../src/runtime-plugins/literature-trace/service/duplicate-undo/errors.mts';
import * as query from '../../src/runtime-plugins/literature-trace/service/nal-query/errors.mts';
import {ownerFailure} from '../../src/runtime-plugins/literature-trace/service/save/errors.mts';
import {host, consumption} from '../../src/agent/note-submission/native-diagnostic.mts';
import {Resource} from '../../src/agent/note-submission/source.mts';

const receipt = {conversationId: '10000000-0000-4000-8000-000000000001', requestId: '10000000-0000-4000-8000-000000000002', resource: Resource.Page('10000000-0000-4000-8000-000000000003')};
const packageKey = 'a'.repeat(64);
function nativeError() {
  const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'fixture_native', 'safe native failure').package(packageKey);
  error.instanceId = '10000000-0000-4000-8000-000000000004'; error.requestId = '10000000-0000-4000-8000-000000000005';
  error.operationId = receipt.requestId; error.exitCode = 7; error.cleanupError = 'safe cleanup'; return error;
}
function dataError() {
  const error = new PluginDataError('fixture_data', 'safe data failure', packageKey, 'fixture-resource', 1, 'read');
  error.safeCause = 'SQLITE_CONSTRAINT'; error.sqliteCode = 'SQLITE_CONSTRAINT'; error.sqliteExtendedCode = 2067; return error;
}
const nativeConversions: readonly ((cause: unknown) => unknown)[] = [
  cause => KnowledgeRouteError.from(cause), cause => ResearchExportRouteError.fromNative(cause),
  cause => IndexError.fromNative(cause, 'rolledBack'), cause => workflowNative(cause, 'validation', 'rolledBack'),
  cause => technical(cause), cause => new ImportJobsProgress('read').bind(cause), cause => host(receipt, packageKey, cause),
];
const dataConversions: readonly ((cause: unknown) => unknown)[] = [
  cause => ConceptFailure.data('read', cause), cause => ReadingUnitFailure.data('read', cause),
  cause => new ReferenceProgress('read').data(cause), cause => UndoProblem.data('header', cause), cause => duplicateReview.data(cause),
];
const owners: readonly ((cause: unknown) => NativeHostError)[] = [
  cause => ConceptFailure.owner(cause).native(), cause => ReadingUnitFailure.owner(cause).native(),
  cause => ReferenceFailure.owner(cause).native(), cause => duplicateReview.owner(cause),
  cause => duplicateMerge.owner('header', cause), cause => duplicateUndo.owner(cause), cause => query.owner(cause), ownerFailure,
];
function rejectsUnrecognized(conversions: readonly ((cause: unknown) => unknown)[], values: readonly unknown[]) {
  for (const convert of conversions) for (const value of values) {
    let caught = false;
    try {convert(value);} catch (cause) {caught = true; assert.equal(cause, value);}
    assert.equal(caught, true, 'an unexpected thrown value must retain its identity');
  }
}

test('Native conversion entries retain original identity, phase and diagnostic fields', () => {
  const cause = nativeError(), before = new TextDecoder().decode(NativeHostErrorSerde.encode(cause));
  assert.equal(KnowledgeRouteError.from(cause), cause);
  assert.equal(ResearchExportRouteError.fromNative(cause).detail, cause);
  assert.deepEqual(IndexError.fromNative(cause, 'rolledBack').detail, {error: cause, outcome: 'rolledBack'});
  const workflow = workflowNative(cause, 'validation', 'rolledBack'); assert.equal(workflow.code, cause.code); assert.equal(workflow.message, cause.message);
  assert.ok(workflow.nativeFailure); assert.equal(requireJsonObject(workflow.nativeFailure).phase, 'validation'); assert.equal(requireJsonObject(workflow.nativeFailure).outcome, 'rolledBack');
  const captured = technical(cause); assert.equal(captured.kind, 'NativeWorkflow'); assert.equal(captured.code(), 'native_workflow_failed');
  const note = host(receipt, 'fallback', cause); assert.equal(note.kind, 'Native'); assert.ok(note.diagnostic);
  assert.equal(note.diagnostic.nativeRequestId, cause.requestId); assert.equal(note.diagnostic.requestId, receipt.requestId);
  assert.equal(note.diagnostic.packageKey, packageKey); assert.equal(note.diagnostic.instanceId, cause.instanceId); assert.equal(note.diagnostic.exitCode, 7);
  assert.equal(new TextDecoder().decode(NativeHostErrorSerde.encode(cause)), before);
});

test('unrecognized Native failures propagate unchanged instead of becoming malformed domain errors', () => {
  rejectsUnrecognized(nativeConversions, [null, undefined, 17, 'unexpected', Symbol('unexpected'), new Error('synthetic internal failure'), dataError(), new DataError('Unavailable'), {code: 'fixture_native', message: 'shape alone is not the owner'}]);
});

test('data conversion entries preserve the actual PluginDataError and committed progress', () => {
  const cause = dataError(), concept = ConceptFailure.data('read', cause), reading = ReadingUnitFailure.data('read', cause);
  assert.deepEqual(concept.problem, {kind: 'data', diagnostic: cause}); assert.equal(concept.native().dataError, cause);
  assert.deepEqual(reading.problem, {kind: 'data', diagnostic: cause}); assert.equal(reading.native().dataError, cause);
  const progress = new ReferenceProgress('postcommit-read'); progress.outcome = 'committed'; progress.recordId = receipt.requestId; progress.currentRevision = 9007199254740993n;
  const failure = progress.data(cause); progress.outcome = 'unknown'; progress.recordId = null;
  assert.equal(failure.progress.outcome, 'committed'); assert.equal(failure.progress.recordId, receipt.requestId); assert.equal(failure.native().currentRevision, 9007199254740993n);
  assert.equal(failure.native().dataError, cause); assert.match(failure.native().message, /已提交/);
  assert.deepEqual(UndoProblem.data('header', cause).cause, {kind: 'data', diagnostic: cause}); assert.equal(duplicateReview.data(cause).dataError, cause);
});

test('unrecognized data failures and trace consumption failures retain their thrown identities', () => {
  const values = [null, undefined, 'unexpected', new Error('synthetic internal failure'), nativeError(), new DataError('Sql'), {code: 'fixture_data', safeCause: 'shape alone is not the owner'}];
  rejectsUnrecognized([...dataConversions, cause => consumption(receipt, packageKey, cause)], values);
});

test('database owner conversions preserve all original categories and safe SQL diagnostics', () => {
  for (const convert of owners) for (const kind of ['Unavailable', 'Pair', 'Sql', 'Log', 'Admission'] as const) {
    const sql = Object.assign(new Error('PRIVATE_SYNTHETIC_SQL'), {code: 'SQLITE_BUSY', errno: 5});
    const error = convert(new DataError(kind, '', sql)); assert.equal(error.code, 'storage_error');
    const wire = new TextDecoder().decode(NativeHostErrorSerde.encode(error)); assert.equal(wire.includes('PRIVATE_SYNTHETIC_SQL'), false);
    assert.equal(wire.includes(kind === 'Sql' ? 'DatabaseBusy' : new DataError(kind).code), true);
  }
  rejectsUnrecognized(owners, [null, undefined, 3, new Error('synthetic internal failure'), nativeError(), dataError(), {kind: 'Sql', cause: 'shape alone is not the owner'}]);
});

test('import-job binding snapshots original progress without replacing Native identity', () => {
  const progress = new ImportJobsProgress('candidate-write'); progress.outcome = 'unknown'; progress.jobId = receipt.requestId; progress.candidateInsertReturned = null;
  const cause = nativeError(); assert.equal(progress.bind(cause), cause); assert.ok(cause.importJobs);
  progress.outcome = 'returned'; progress.jobId = null;
  assert.equal(cause.importJobs.outcome, 'unknown'); assert.equal(cause.importJobs.jobId, receipt.requestId);
  assert.equal(cause.requestId, '10000000-0000-4000-8000-000000000005'); assert.equal(cause.operationId, receipt.requestId);
});
