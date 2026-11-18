/** Original hbs_commands.rs and hbs_commands/native_tests.rs. Diagnostic contract only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {CommandError, identity, staticWorkerFailure} from '../../../src/hbs-commands.mts';
import {CommitSerde} from '../../../src/hbs-storage.mts';
import {BoundaryFailure, HbsOutcome} from '../../../src/hbs-storage/boundary.mts';
import {Failure, FailureCause} from '../../../src/ai/structured-resource-validation/flow.mts';
import {NativeHostError, NativeProfile} from '../../../src/runtime-plugins/native/index.mts';
import {SafeDatabaseError} from '../../../src/runtime-plugins/native/safe-database-error.mts';
import {HbsOperationError} from '../../../src/runtime-plugins/literature-hbs/failure.mts';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {object, stringify, failure, rejection} from './service-original-fixture.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
function boundary(cause: FailureCause, outcome: HbsOutcome, error = 'MODEL_INVALID_DOCUMENT：invalid_content $.fields original safe cause', rollback: SafeDatabaseError | null = null, phase = 'validation'): BoundaryFailure {
  return new BoundaryFailure(new Failure(error, cause), phase, outcome, rollback);
}
function wire(value: HbsOperationError, request: string) {return object(CommandError.fromOperation(value, request).toJSON());}
test('production_boundary_is_closed_and_diagnostics_keep_request_identity', () => {
  const id = '00000000-0000-4000-8000-000000000186'; identity('note', id); identity('structured', id); assert.throws(() => identity('text', id)); assert.throws(() => identity('note', '../../outside'));
  assert.deepEqual(CommandError.fromCause('MODEL_DRAFT_PENDING：草稿保留', 'req:1').toJSON(), {code: 'MODEL_DRAFT_PENDING', message: 'MODEL_DRAFT_PENDING：草稿保留', requestId: 'req:1'});
  assert.throws(() => CommitSerde.decode(encodeJsonValue({id: 'req', expectedVersion: 1n, saved: null, baseline: null, sql: 'unexpected'})));
});
test('static_worker_failure_keeps_core_identity_without_a_native_plugin', () => {
  const result = object(staticWorkerFailure('core-only-static:1').toJSON()); assert.equal(result.code, 'MODEL_STORAGE_ERROR'); assert.equal(result.requestId, 'core-only-static:1'); assert.equal(Object.hasOwn(result, 'nativeFailure'), false);
});
test('actual_native_rejection_keeps_model_and_independent_request_identities', () => {
  const result = wire(HbsOperationError.Boundary(boundary(FailureCause.NativeRejection({packageKey: 'a'.repeat(64), instanceId: 'native-instance', nativeRequestId: 'native-request:7'}), HbsOutcome.RolledBack)), 'core-request:1');
  assert.equal(result.code, 'MODEL_INVALID_DOCUMENT'); assert.equal(result.message, 'MODEL_INVALID_DOCUMENT：invalid_content $.fields original safe cause'); assert.equal(result.requestId, 'core-request:1');
  assert.deepEqual(result.nativeFailure, {kind: 'pureRejected', phase: 'validation', outcome: 'rolledBack', pluginId: 'literature_library', code: 'invalid_input', packageKey: 'a'.repeat(64), instanceId: 'native-instance', nativeRequestId: 'native-request:7'});
});
test('source_sql_keeps_safe_driver_cause_and_model_context_without_a_fake_frame', async t => {
  const db = await openDatabase(); t.after(() => db.close());
  await db.exec("create table diagnostic_fixture(value); create trigger private_driver before insert on diagnostic_fixture begin select raise(abort,'PRIVATE_DRIVER_MESSAGE'); end;");
  const sql = await rejection(() => db.run('insert into diagnostic_fixture values(1)', [])); assert.ok(sql instanceof Error); assert.ok(sql.message.includes('PRIVATE_DRIVER_MESSAGE'));
  const result = wire(HbsOperationError.Boundary(boundary(FailureCause.SourceDatabase(SafeDatabaseError.sql('source-read', sql)), HbsOutcome.RolledBack, `MODEL_INVALID_DOCUMENT：${sql.message}`)), 'core-request:2');
  assert.equal(result.code, 'MODEL_STORAGE_ERROR'); assert.ok(String(result.message).includes('MODEL_INVALID_DOCUMENT'));
  const native = object(result.nativeFailure!); assert.equal(native.kind, 'sourceData'); assert.equal(object(native.databaseError!).safeCause, 'sqlite_operation_failed'); assert.equal(typeof object(native.databaseError!).sqliteCode, 'string');
  assert.equal(Object.hasOwn(native, 'nativeRequestId'), false); assert.equal(Object.hasOwn(native, 'packageKey'), false); assert.equal(stringify(result).includes('PRIVATE_DRIVER_MESSAGE'), false);
});
test('technical_failure_keeps_fixed_process_metadata_and_omits_arbitrary_child_text', () => {
  const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_spawn_failed', 'process I/O failed (operation=child_start_kill, kind=PermissionDenied, raw_os_error=Some(13))'); error.packageKey = 'b'.repeat(64);
  const result = wire(HbsOperationError.native(error, 'validation', HbsOutcome.RolledBack), 'core-request:3'); assert.equal(result.code, 'MODEL_STORAGE_ERROR'); assert.ok(String(result.message).includes('operation=child_start_kill, kind=PermissionDenied, raw_os_error=Some(13)'));
  const privateError = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_output_failed', 'PRIVATE_BODY /private/path Authorization: secret'); privateError.cleanupError = 'PRIVATE_CLEANUP';
  const privateResult = wire(HbsOperationError.native(privateError, 'validation', HbsOutcome.Unknown), 'core-request:4'); assert.equal(stringify(privateResult).includes('PRIVATE_'), false); const native = object(privateResult.nativeFailure!);
  assert.equal(native.code, 'plugin_host_output_failed'); assert.equal(native.outcome, 'unknown');
});
test('failed_rejection_rollback_and_committed_errors_cannot_look_definite', () => {
  const rejected = boundary(FailureCause.NativeRejection({packageKey: 'c'.repeat(64), instanceId: 'instance', nativeRequestId: 'native:8'}), HbsOutcome.Unknown, undefined, SafeDatabaseError.invariant('rollback_failed', 'rollback'));
  const result = wire(HbsOperationError.Boundary(rejected), 'core:8'), native = object(result.nativeFailure!); assert.equal(native.outcome, 'unknown'); assert.equal(object(native.rollbackError!).code, 'rollback_failed');
  const committed = object(wire(HbsOperationError.Boundary(boundary(FailureCause.Original, HbsOutcome.Committed)), 'core:9').nativeFailure!); assert.equal(committed.kind, 'technical'); assert.equal(committed.outcome, 'committed');
  const unknown = wire(HbsOperationError.Boundary(boundary(FailureCause.Original, HbsOutcome.Unknown, 'MODEL_RECOVERY_INVALID：PRIVATE_DATABASE_CAUSE')), 'core:10'); assert.equal(object(unknown.nativeFailure!).kind, 'technical'); assert.equal(stringify(unknown).includes('PRIVATE_DATABASE_CAUSE'), false);
  const postcommit = wire(HbsOperationError.Boundary(boundary(FailureCause.Original, HbsOutcome.Committed, 'MODEL_STORAGE_ERROR：not_found：找不到结构化资源', null, 'postcommit-read')), 'core:11');
  assert.equal(object(postcommit.nativeFailure!).code, 'not_found'); assert.equal(postcommit.message, 'MODEL_STORAGE_ERROR：not_found：找不到结构化资源'); assert.equal(Object.hasOwn(object(postcommit.nativeFailure!), 'nativeRequestId'), false);
});
