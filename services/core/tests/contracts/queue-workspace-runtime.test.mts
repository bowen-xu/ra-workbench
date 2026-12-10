import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DataError} from '../../src/data-interface/error.mts';
import {Flow, FailureCause} from '../../src/ai/structured-resource-validation/flow.mts';
import {SourcePause} from '../../src/data-interface/sql-immediate/workspace-source.mts';
import {executeSql} from '../../src/data-interface/sql-immediate/kernel.mts';
import {SqlImmediateFailure, diagnostic} from '../../src/data-interface/sql-immediate/types.mts';
import {cancelQueuePreview} from '../../src/data-interface/sql-immediate/preview-cancel.mts';
import {queuePreviewCancelStatus} from '../../src/data-interface/sql-immediate/preview-cancel/status.mts';
import {checkPrepareProof} from '../../src/data-interface/sql-immediate/preview-cancel/compact.mts';
import {readRetirementIn} from '../../src/data-interface/sql-immediate/preview-cancel/retirement.mts';
import {fixture, workspaceFixture, rejected, command, state, record, conversation, workspaceResource, input, operation} from './queue-workspace-boundaries-fixture.mts';
const fence = {epoch: '10000000-0000-4000-8000-000000000010', position: 9007199254740993n};
const read = {conversationId: conversation, resourceId: workspaceResource, inputId: input, requestId: command.previewRequestId};
const encoded = (revision: bigint | string = 2n, version = 1n) => Buffer.from(encodeJsonValue([version, revision, ['cancelPreview', input, command.previewRequestId]])).toString();
function recovery(cause: unknown): boolean {return cause instanceof DataError && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required';}

test('source need leaves SQL only after confirmed rollback and retains exact input identity', async t => {
  const f = await fixture(t), need = {token: 'synthetic owned source input'}, pause = new SourcePause<typeof need>(operation, 'source-pause');
  const executed = executeSql(f.database, operation, async (_tx, at) => {await f.sql.run("UPDATE fixture_data SET value='uncommitted'"); return pause.capture(Promise.reject(Flow.need(need)), at);});
  const flow = await rejected(() => pause.finish(executed)); assert.ok(flow instanceof Flow); assert.equal(flow.kind, 'need'); assert.equal(flow.need, need);
  assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async guard => assert.equal((await guard.raw.get('SELECT value FROM fixture_data'))?.value, 'before'));
});
test('source failure retains its original diagnostic cause across real rollback', async t => {
  const f = await fixture(t), origin = {packageKey: 'synthetic-package', instanceId: operation, nativeRequestId: input}, source = FailureCause.NativeRejection(origin);
  const pause = new SourcePause(operation, 'source-pause'), original = new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'original', 'changed'));
  const result = await rejected(() => pause.finish(executeSql(f.database, operation, async (_tx, at) => pause.capture(Promise.reject(Flow.fail({error: original, cause: source})), at))));
  assert.ok(result instanceof Flow); assert.equal(result.kind, 'fail'); assert.equal(result.failure.error, original); assert.equal(result.failure.cause, source);
  await f.database.withGuard(async guard => assert.equal(guard.raw.inTransaction, false));
});
test('unknown source unwind preserves identity, blocks admission and leaves transaction open', async t => {
  const f = await fixture(t), original = Symbol('unsettled source'), pause = new SourcePause(operation, 'source-pause');
  const result = await rejected(() => pause.finish(executeSql(f.database, operation, async (_tx, at) => pause.capture(Promise.reject(original), at))));
  assert.ok(result instanceof Flow); assert.equal(result.kind, 'fail'); assert.equal(result.failure.error, original); assert.equal(f.sql.inTransaction, true);
  await assert.rejects(f.database.lock(), recovery); await f.reopen(); await f.database.withGuard(async guard => assert.equal(guard.raw.inTransaction, false));
});
test('an unconfirmed rollback cannot release the retained source need', async () => {
  const need = {token: 'owned input'}, pause = new SourcePause<typeof need>(operation, 'source-pause');
  await rejected(() => pause.capture(Promise.reject(Flow.need(need)), fence));
  const original = new SqlImmediateFailure('Unknown', diagnostic(operation, fence, 'rollback', 'rollback_unconfirmed'));
  const result = await rejected(() => pause.finish(Promise.reject(original))); assert.ok(result instanceof Flow); assert.equal(result.kind, 'fail'); assert.equal(result.failure.error, original);
});

test('ordinary cancellation commits the real queue and exact retry replays one proof', async t => {
  const f = await workspaceFixture(t), [queue, receipt] = await cancelQueuePreview(f.database, command);
  assert.equal(queue.revision(), 3n); assert.equal(queue.paused(), true); assert.equal(queue.preparing(), null); assert.equal(queue.inputs()[0]?.id, input); assert.equal(receipt.replayed, false);
  assert.equal((await f.sql.get('SELECT count(*) AS count FROM agent_input_queue_previews'))?.count, 0);
  assert.equal((await f.sql.get('SELECT command_json FROM agent_input_queue_receipts'))?.command_json, encoded());
  const [again, proof] = await cancelQueuePreview(f.database, command); assert.ok(queue.equals(again)); assert.equal(proof.replayed, true);
  assert.equal((await f.sql.get('SELECT count(*) AS count FROM data_sql_operation_receipts'))?.count, 1);
  const status = await queuePreviewCancelStatus(f.database, command); assert.equal(status.kind, 'committed');
  await f.reopen(); const reopened = await queuePreviewCancelStatus(f.database, command); assert.equal(reopened.kind, 'committed');
});
test('cancellation corrupt frozen input rolls back and blocks the actual owner', async t => {
  const f = await workspaceFixture(t); await f.sql.run('UPDATE agent_submissions SET input_json=?', ['invalid frozen input']);
  const result = await rejected(() => cancelQueuePreview(f.database, command)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Corrupt'); assert.equal(result.diagnostic()?.safeCause, 'queue_cancel_state_corrupt');
  assert.equal(f.sql.inTransaction, false); assert.equal((await f.sql.get('SELECT count(*) AS count FROM data_sql_operation_receipts'))?.count, 0); await assert.rejects(f.database.lock(), recovery);
});
test('cancellation unbound authorization remains a known NotFound refusal', async t => {
  const f = await workspaceFixture(t); await f.sql.exec('DELETE FROM agent_conversation_bindings');
  const result = await rejected(() => cancelQueuePreview(f.database, command)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Domain');
  assert.equal(result.reason && 'code' in result.reason ? result.reason.code : undefined, 'NotFound'); await f.database.withGuard(async guard => assert.equal(guard.raw.inTransaction, false));
});

test('retirement no candidate remains absent', async t => {const f = await fixture(t); assert.equal(await readRetirementIn(f.sql, read, state(), fence), null);});
test('retirement discovers by the actual original request_id and retains missing-proof identity', async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [operation, conversation, encoded(), 'unused']);
  const result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'RecoveryRequired'); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_sql_proof_missing'); assert.equal(result.diagnostic()?.operationId, operation);
});
for (const [name, revision, version] of [['negative revision', -1n, 1n], ['u64 overflow', 1n << 64n, 1n], ['noninteger revision', '2', 1n], ['unsupported version', 2n, 2n]] as const) test(`retirement rejects ${name} as original command corruption`, async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [operation, conversation, encoded(revision, version), 'unused']);
  const result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Corrupt'); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_command_invalid'); assert.equal(result.diagnostic()?.operationId, command.previewRequestId);
});
test('retirement distinguishes ambiguous history and invalid operation UUID', async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', ['not-a-uuid', conversation, encoded(), 'unused']);
  let result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_operation_invalid');
  await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [operation, conversation, encoded(), 'unused']);
  result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_ambiguous');
});
test('retirement nil operation reaches original cancellation identity validation', async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', ['00000000-0000-0000-0000-000000000000', conversation, encoded(), 'unused']);
  const result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Invalid'); assert.equal(result.diagnostic()?.safeCause, 'invalid_queue_cancel_identity');
});
test('retirement invalid SQL text column retains the original storage boundary', async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [Buffer.from('not-text'), conversation, encoded(), 'unused']);
  const result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Unavailable'); assert.equal(result.diagnostic()?.safeCause, 'sql_registration_failed');
});
test('retirement rejects a current preview before reading the frozen submission scope', async t => {
  const f = await workspaceFixture(t); await cancelQueuePreview(f.database, command); await f.sql.exec('DROP TABLE agent_submissions');
  const row = await f.sql.get('SELECT epoch,materialized_position FROM data_runtime_state'), at = {epoch: String(row?.epoch), position: BigInt(String(row?.materialized_position))};
  const result = await rejected(() => readRetirementIn(f.sql, read, {...state(), current: true}, at)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Corrupt'); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_scope_invalid');
});

test('cancellation retains corruption from scope validation of a decodable frozen record', async t => {
  const f = await workspaceFixture(t);
  const saved = record();
  await f.sql.run('UPDATE agent_submissions SET input_json=?', [Buffer.from(SubmissionInputSerde.encode({...saved.input, context: [{...saved.input.context[0]!, anchor: null}]})).toString()]);
  const result = await rejected(() => cancelQueuePreview(f.database, command)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Corrupt'); assert.equal(result.diagnostic()?.safeCause, 'queue_cancel_state_corrupt'); await assert.rejects(f.database.lock(), recovery);
});
test('retirement rejects floating-point version syntax rather than weakening the u8 decoder', async t => {
  const f = await fixture(t); await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [operation, conversation, encoded().replace('[1,', '[1.0,'), 'unused']);
  const result = await rejected(() => readRetirementIn(f.sql, read, state(), fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Corrupt'); assert.equal(result.diagnostic()?.safeCause, 'queue_retirement_command_invalid');
});
test('compaction prepare proof retains a nontext stored command as a SQL read failure', async t => {
  const f = await workspaceFixture(t);
  await f.sql.run('INSERT INTO agent_compaction_preparations VALUES(?,?,0)', [conversation, command.previewRequestId]);
  await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [command.previewRequestId, conversation, Buffer.from('not-text'), 'unused']);
  const result = await rejected(() => checkPrepareProof(f.sql, command, fence)); assert.ok(result instanceof SqlImmediateFailure); assert.equal(result.kind, 'Unavailable'); assert.equal(result.diagnostic()?.phase, 'queue-cancel-prepare'); assert.equal(result.diagnostic()?.safeCause, 'sql_registration_failed');
});
