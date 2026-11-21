import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Full original analysis capture4 + failure2 + manager3 cases and SQL helpers. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import type {HistoryRequestV1} from '@research-assistant/workbench-backend-sdk/analysis-history';
import {InvalidColumnType, FromSqlConversionFailure} from '../../../../src/storage/sql-values.mts';
import {capture} from '../../../../src/runtime-plugins/literature-analysis/capture.mts';
import {Error as HistoryError} from '../../../../src/runtime-plugins/literature-analysis/failure.mts';
import {AnalysisError} from '../../../../src/runtime-plugins/literature-analysis/error.mts';
import * as workflowFailure from '../../../../src/runtime-plugins/literature-analysis/workflow-failure.mts';
import {PaperAnalysisWorkflowManager} from '../../../../src/runtime-plugins/literature-analysis/manager.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {AnalysisSupportError} from '../../../../src/ai/analysis-support.mts';
import {AiError, AiCommandError} from '../../../../src/ai/error.mts';
import {BoundaryFailure} from '../../../../src/hbs-storage/boundary.mts';
import {Failure} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {rejected, object} from './fixture.mts';
function statements() {return {workflow: "select 'workflow','paper','snapshot','failed','provider','model',null,'v1',null,1,null,'old','now',null,null where ?1 is not null", latest: "select 'workflow' where ?1 is not null", turns: "select 'turn','workflow',0,'paper_overview','interrupted',null,'old',null where ?1 is not null", attempts: "select 'attempt','turn',1,'interrupted','[]','provider','model',null,null,null,null,null,null,null,null,null,'old',null,null,null,null,null,null,null,null,null,null,null where ?1 is not null"};}
const request = (): HistoryRequestV1 => ({kind: 'get', workflowId: 'workflow'});
test('absent_header_preserves_lazy_reads', async () => {
  const db = await openFixtureConnection(':memory:'); try {const sql = statements(); sql.workflow = "select 'never' where ?1 is null"; sql.turns = 'select * from must_not_be_read where ?1 is not null'; assert.equal(await capture(db, request(), sql), null);
    sql.latest = "select 'never' where ?1 is null"; sql.workflow = 'select * from must_not_be_read where ?1 is not null'; assert.equal(await capture(db, {kind:'latest',paperId:'paper'}, sql), null);
  } finally {await db.close();}
});
test('workflow_optional_conversation_keeps_original_decode_position', async () => {
  const db = await openFixtureConnection(':memory:'); try {const sql = statements(); sql.workflow = "select 'workflow',x'ff','snapshot','failed','provider','model',null,'v1',null,1,null,'old','now',null,x'ff' where ?1 is not null";
    const error = await rejected(capture(db, request(), sql)); assert.ok(error instanceof AiError && error.kind === 'Database'); assert.ok(error.databaseError instanceof InvalidColumnType); assert.equal(requireFixtureValue(error.databaseError).column, 14); assert.equal(requireFixtureValue(error.databaseError).sqlType, 'Blob');
  } finally {await db.close();}
});
test('attempt_json_is_decoded_before_its_identifier_and_shared_ids', async () => {
  const db = await openFixtureConnection(':memory:'); try {const sql = statements(); sql.attempts = "select x'ff','turn',1,'interrupted','broken','provider','model',null,null,null,null,null,null,null,null,null,'old',null,null,null,null,null,x'ff',null,null,null,null,null where ?1 is not null";
    const error = await rejected(capture(db, request(), sql)); assert.ok(error instanceof AiError && error.kind === 'Database'); assert.ok(error.databaseError instanceof FromSqlConversionFailure); assert.equal(requireFixtureValue(error.databaseError).column, 4); assert.equal(requireFixtureValue(error.databaseError).sqlType, 'Text');
  } finally {await db.close();}
});
test('owned_capture_keeps_messages_and_releases_the_connection', async () => {
  const db = await openFixtureConnection(':memory:'), owned = await capture(db, request(), statements()); assert.ok(owned); assert.equal(owned.row.id, 'workflow'); assert.equal(owned.turns[0]?.attempts[0]?.status, 'interrupted'); assert.deepEqual(owned.turns[0]?.attempts[0]?.normalizedMessages, []);
  await db.close(); assert.equal(owned.turns[0]?.row.id, 'turn');
});
test('workflow_boundary_keeps_existing_native_identity_and_original_null_shape', () => {
  const failure = () => {const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_source_changed', 'Safe source changed').package('selected-package'); native.instanceId = 'actual-instance'; native.requestId = 'actual-request'; return new AiError('NativeWorkflow', {code:'native_workflow_failed',failure:native});};
  const wire = workflowFailure.original(failure(), 'source-read', 'notStarted'); assert.equal(wire.code, 'plugin_host_source_changed'); const native = object(wire.nativeFailure); assert.equal(native.packageKey, 'selected-package'); assert.equal(native.instanceId, 'actual-instance'); assert.equal(native.requestId, 'actual-request');
  const boundary = workflowFailure.boundary(new BoundaryFailure(Failure.original(new AnalysisError('Core', new AnalysisSupportError(failure()))), 'write', 'rolledBack')); assert.deepEqual(boundary.nativeFailure, wire.nativeFailure);
  const original = workflowFailure.original(new AiError('InvalidInput', 'original cause'), 'validation', 'notStarted'); assert.equal(Object.hasOwn(original, 'nativeFailure'), true); assert.equal(original.nativeFailure, null); assert.equal(original.message, 'original cause');
});
test('history_read_retains_the_actual_native_message_and_read_only_outcome', () => {
  const message = '所选文献包未声明原论文分析历史投影能力。', wire = HistoryError.technical('plugin_host_capability_unavailable', message).intoWire({kind:'latest',paperId:'paper'}, 'a'.repeat(64));
  assert.equal(wire.message, message); const native = object(wire.nativeFailure); assert.equal(native.outcome, 'notStarted'); assert.equal(native.phase, 'source-read'); assert.equal(wire.paperId, 'paper');
});
test('lease_owns_registration_and_cancel_signal', async () => {
  const manager = new PaperAnalysisWorkflowManager(), lease = manager.register('request-1'), other = manager.register('request-2'); assert.equal(await manager.cancel('request-1'), true); assert.equal(lease.signal().isCancelled(), true); assert.equal(other.signal().isCancelled(), false);
  lease[Symbol.dispose](); assert.equal(await manager.cancel('request-1'), false); other[Symbol.dispose](); using next = manager.register('request-3');
});
test('independent_workflows_can_run_without_sharing_cancellation', async () => {
  const manager = new PaperAnalysisWorkflowManager(); using first = manager.register('request-1'); using second = manager.register('request-2'); assert.throws(() => manager.register('request-1')); assert.equal(await manager.cancel('request-1'), true); assert.equal(first.signal().isCancelled(), true); assert.equal(second.signal().isCancelled(), false);
});
test('paper_lease_prevents_duplicate_launch_and_exposes_the_exact_cancel_identity', async () => {
  const manager = new PaperAnalysisWorkflowManager(), first = manager.registerForPaper('request-1', 'paper'); using other = manager.registerForPaper('request-2', 'other'); assert.throws(() => manager.registerForPaper('request-3', 'paper')); assert.equal(manager.activeRequest('paper'), 'request-1');
  assert.equal(await manager.cancel('request-1'), true); assert.equal(first.signal().isCancelled(), true); assert.equal(other.signal().isCancelled(), false); assert.throws(() => manager.registerForPaper('request-4', 'paper')); first[Symbol.dispose](); assert.equal(manager.activeRequest('paper'), null); using next = manager.registerForPaper('request-5', 'paper');
});
