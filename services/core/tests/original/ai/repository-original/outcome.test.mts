import {originalSql, Authorization, type AuthContext} from "../../sqlite-hooks.mts";
/** All eight shared_outcome_tests.rs originals; real SQL/hook/fence owners. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {closeDatabase, retainDatabase} from '../../agent/catalog-child-original/sql-fixture.mts';
import {NativeSqliteError} from '../../../../src/storage/native-sqlite/types.mts';
import {AgentEvent, encodeAgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {finishRunGuarded, ensureSharedRunOutcome} from '../../../../src/ai/run-state-repository.mts';
import {finishRun} from '../runtime-original/fixture.mts';
import {statusForOutcome} from '../../../../src/agent/repository/legacy-ai-runs.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {scalar, rowValues, database, expectAiError, denySchemaAfterWrite, clearAuthorizer} from './fixture.mts';
const generatingSql = "insert into ai_runs (id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values(?1,'selection_explanation','generating','fixture-generation','fixture-v1','test','test',1,'',?2,0,100,100,1000,'now','now')";
// sqlite/sqlite 3.50.2 src/sqlite.h.in: SQLITE_BUSY | (2 << 8).
const SQLITE_BUSY_SNAPSHOT = 5 | (2 << 8);
async function guardedFixture() {
  const root = await mkdtemp(join(tmpdir(), 'terminal-owner-original-')), path = join(root, 'data.sqlite'), sql = await openFixtureConnection(path); await sql.exec('pragma foreign_keys=on'); await migrate(sql);
  const run = randomUUID(); await sql.run(generatingSql, [run, 'a'.repeat(64)]); const owner = await Database.open(sql, join(root, 'log'));
  return {root, path, run, owner, async cleanup() {await closeDatabase(owner); await rm(root, {recursive: true, force: true});}};
}
test('guarded_terminal_commit_failure_blocks_the_data_owner', async () => {
  const f = await guardedFixture(); try {
    const guard = await f.owner.lock(); await guard.raw.exec("create temp table fault_parent(id text primary key); create temp table fault_child(id text references fault_parent(id) deferrable initially deferred); create temp trigger fault_terminal after update on main.ai_runs begin insert into fault_child values('missing'); end;");
    const error = await expectAiError(finishRunGuarded(guard, f.run, 'failed', null, null, null), 'RunTerminalUnknown'); assert.ok(typeof error.detail === 'object' && error.detail !== null && 'phase' in error.detail);
    assert.ok('sqliteExtendedCode' in error.detail); assert.equal(error.detail.phase, 'commit'); assert.equal(error.detail.safeCause, 'sql_commit_outcome_unknown'); assert.equal(error.detail.sqliteExtendedCode, 787);
    assert.equal(error.code(), 'ai_run_terminal_outcome_unknown'); assert.ok(error.userMessage().includes(f.run)); await guard.close(); await assert.rejects(f.owner.lock()); await closeDatabase(f.owner);
    const reopened = await Database.open(await openFixtureConnection(f.path), join(f.root, 'log')); await using closing = retainDatabase(reopened); await using held = await reopened.lock(); assert.equal(await scalar(held.raw, 'select status from ai_runs where id=?1', [f.run]), 'generating');
  } finally {await f.cleanup();}
});
test('guarded_terminal_rollback_failure_preserves_original_error_and_blocks', async () => {
  const f = await guardedFixture(); try {
    const guard = await f.owner.lock(); await guard.raw.exec("create temp trigger fault_terminal before update on main.ai_runs begin select raise(abort,'fixture failure'); end;");
    originalSql(guard.raw).authorizer((context: AuthContext) => context.action.kind === 'Transaction' && context.action.operation === 'Rollback' ? Authorization.Deny : Authorization.Allow);
    const error = await expectAiError(finishRunGuarded(guard, f.run, 'failed', null, null, null), 'RunTerminalUnknown'); assert.ok(typeof error.detail === 'object' && error.detail !== null && 'phase' in error.detail);
    assert.equal(error.detail.phase, 'rollback'); assert.equal(error.detail.safeCause, 'sql_rollback_failed'); assert.equal(error.detail.priorCode, 'storage_error');
    clearAuthorizer(guard.raw); await guard.raw.exec('rollback'); await guard.close(); await assert.rejects(f.owner.lock());
  } finally {await f.cleanup();}
});
test('guarded_terminal_known_conflict_does_not_block_the_data_owner', async () => {
  const f = await guardedFixture(); try {
    const guard = await f.owner.lock(); await finishRunGuarded(guard, f.run, 'failed', null, null, null);
    await expectAiError(finishRunGuarded(guard, f.run, 'failed', null, null, null), 'RunTerminalConflict'); await guard.close(); await using available = await f.owner.lock();
  } finally {await f.cleanup();}
});
test('late_terminal_update_does_not_rewrite_an_existing_outcome_or_stage', async () => {
  const db = await database(); try {
    const run = randomUUID(), stage = randomUUID();
    await db.run("insert into ai_runs (id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values(?1,'selection_explanation','failed','fixture-generation','fixture-v1','test','test',1,'',?2,0,100,100,1000,'now','now')", [run, 'a'.repeat(64)]);
    await db.run("insert into ai_run_stages (id,run_id,stage_kind,attempt,status,created_at) values(?1,?2,'generating',1,'running','now')", [stage, run]);
    const error = await expectAiError(finishRun(db, run, 'canceled', 'late_cancel', null, null)); assert.equal(error.code(), 'ai_run_terminal_conflict'); assert.ok(error.userMessage().includes(run));
    await expectAiError(finishRun(db, run, 'failed', null, null, null), 'RunTerminalConflict');
    assert.deepEqual(await rowValues(db, 'select run.status, stage.status from ai_runs run join ai_run_stages stage on stage.run_id=run.id where run.id=?1', [run]), ['failed', 'running']);
  } finally {await db.close();}
});
test('terminal_projection_rejects_a_changed_shared_binding_snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'terminal-snapshot-original-')), path = join(root, 'terminal-snapshot.sqlite'), db = await openFixtureConnection(path);
  try {
    await migrate(db); await db.exec('pragma journal_mode=WAL'); const run = randomUUID(), conversation = randomUUID(), request = randomUUID();
    await db.run(generatingSql, [run, 'a'.repeat(64)]); await db.run("insert into agent_conversations(id,title) values(?1,'fixture')", [conversation]);
    const peer = await openFixtureConnection(path); let injected = false;
    try {
      originalSql(db).authorizer(async (context: AuthContext) => {
        if (context.action.kind === 'Update' && context.action.tableName === 'ai_runs' && !injected) {
          injected = true;
          // The physical callback waits for the peer's commit before returning.
          // Both connections retain their actual worker and WAL snapshot owners.
          await peer.run("insert into agent_legacy_ai_run_bindings(ai_run_id,conversation_id,request_id,task_kind) values(?1,?2,?3,'selection_explanation')", [run, conversation, request]);
        } return Authorization.Allow;
      });
      let failure: unknown; try {await finishRun(db, run, 'failed', null, null, null);} catch (error) {failure = error;}
      clearAuthorizer(db); assert.equal(injected, true); assert.ok(failure instanceof AiError && failure.kind === 'Database');
      const databaseError = failure.databaseError; assert.ok(databaseError instanceof NativeSqliteError); assert.equal(databaseError.errno, SQLITE_BUSY_SNAPSHOT);
      assert.deepEqual(await rowValues(db, 'select run.status, binding.terminal_status from ai_runs run join agent_legacy_ai_run_bindings binding on binding.ai_run_id=run.id where run.id=?1', [run]), ['generating', null]);
      await expectAiError(finishRun(db, run, 'failed', null, null, null), 'TemporaryUnavailable');
    } finally {await peer.close();}
  } finally {await db.close(); await rm(root, {recursive: true, force: true});}
});
test('binding_catalog_read_failure_rolls_back_terminal_projection', async () => {
  const db = await database(); try {
    const id = randomUUID(); await db.run(generatingSql, [id, 'a'.repeat(64)]); const denied = denySchemaAfterWrite(db, 'ai_runs');
    let failure: unknown; try {await finishRun(db, id, 'failed', 'fixture', 'failure', null);} catch (error) {failure = error;}
    clearAuthorizer(db); assert.equal(denied.value, true); assert.ok(failure instanceof AiError && failure.kind === 'Database');
    assert.equal(await scalar(db, 'select status from ai_runs where id=?1', [id]), 'generating');
  } finally {await db.close();}
});
test('terminal_projection_requires_the_matching_shared_outcome', () => {
  assert.equal(statusForOutcome('completed', true, false), 'needs_review'); assert.equal(statusForOutcome('failed', false, false), 'failed');
  assert.equal(statusForOutcome('canceled', false, false), 'canceled'); assert.equal(statusForOutcome('interrupted', false, false), 'partial'); assert.equal(statusForOutcome('completed', false, false), null);
});
test('completed_shared_turn_without_candidate_cannot_finish_as_reviewable', async () => {
  const db = await database(); try {
    const run = randomUUID(), conversation = randomUUID(), request = randomUUID(), turn = randomUUID(), snapshot = randomUUID();
    await db.run("insert into agent_conversations(id,title) values(?1,'legacy')", [conversation]);
    await db.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')", [conversation, request, turn, snapshot]);
    await db.run(generatingSql, [run, 'a'.repeat(64)]); await db.run("insert into agent_legacy_ai_run_bindings(ai_run_id,conversation_id,request_id,task_kind) values(?1,?2,?3,'selection_explanation')", [run, conversation, request]);
    const payloads: EventPayload[] = [{type: 'turnStarted', taskKind: 'regular', turnId: turn, contextSnapshotId: snapshot, model: {providerId: 'fixture-generation', modelId: 'fixture-v1', revision: null}}, {type: 'turnFinished', turnId: turn, outcome: 'completed'}];
    for (const [ordinal, payload] of payloads.entries()) {
      const event = AgentEvent.new(ConversationId.fromUuid(conversation), BigInt(ordinal + 1), 1n, request, payload);
      await db.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)', [conversation, BigInt(ordinal), new TextDecoder().decode(encodeAgentEvent(event))]);
    }
    await expectAiError(ensureSharedRunOutcome(db, run, 'needs_review'), 'TemporaryUnavailable');
    await db.run("insert into ai_run_stages\n             (id, run_id, stage_kind, attempt, status, error_code, error_message,\n              started_at, finished_at, created_at)\n             values (?1, ?2, 'validating', 1, 'failed', 'invalid_input',\n                     'structured output rejected', 'now', 'now', 'now')", [randomUUID(), run]);
    await finishRun(db, run, 'failed', 'invalid_input', 'structured output rejected', null);
    assert.deepEqual(await rowValues(db, 'select run.status, binding.terminal_status\n             from ai_runs run\n             join agent_legacy_ai_run_bindings binding on binding.ai_run_id = run.id\n             where run.id = ?1', [run]), ['failed', 'failed']);
    await expectAiError(finishRun(db, run, 'failed', null, null, null), 'RunTerminalConflict'); assert.equal(await scalar(db, 'select terminal_status from agent_legacy_ai_run_bindings where ai_run_id=?1', [run]), 'failed');
  } finally {await db.close();}
});
