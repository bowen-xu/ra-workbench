import {string as requireJsonString} from "../../serde-value.mts";
import {originalSql, Authorization, type AuthContext} from "../../sqlite-hooks.mts";
/** All six original run_repository/create_tests.rs identity/settlement cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sqlInteger} from '../../sqlite-values.mts';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {closeDatabase, retainDatabase} from '../../agent/catalog-child-original/sql-fixture.mts';

import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {RunCreateIdentities} from '../../../../src/ai/run-repository/create.mts';
import {AiCommandError} from '../../../../src/ai/error.mts';
import {database, TestDirectory, insertSelectionSource, selectionDraft, preview, insertRunIn, insertRunGuarded, scalar, expectAiError} from './fixture.mts';
const commitFault = "create temp table fault_parent(id text primary key);\n         create temp table fault_child(id text references fault_parent(id) deferrable initially deferred);\n         create temp trigger fault_ai_run after insert on main.ai_runs\n         begin insert into fault_child values ('missing'); end;";
const denyRollback = (context: AuthContext) => context.action.kind === 'Transaction' && context.action.operation === 'Rollback' ? Authorization.Deny : Authorization.Allow;
async function guardedFixture(foreignKeys = false) {
  const root = await mkdtemp(join(tmpdir(), 'run-create-original-')), path = join(root, 'data.sqlite'), sql = await openFixtureConnection(path);
  if (foreignKeys) await sql.exec('pragma foreign_keys=on'); await migrate(sql); const [anchor] = await insertSelectionSource(sql), credentials = await TestDirectory.new();
  const draft = selectionDraft(anchor); draft.confirmedScopeHash = (await preview(sql, credentials.credentials(), draft)).scopeHash;
  const owner = await Database.open(sql, join(root, 'log'));
  return {root, path, draft, credentials, owner, async cleanup() {await closeDatabase(owner); await credentials[Symbol.asyncDispose](); await rm(root, {recursive: true, force: true});}};
}
test('selection_run_reuses_generated_identities_after_confirmed_rollback', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); try {
    const [anchor] = await insertSelectionSource(db), draft = selectionDraft(anchor); draft.confirmedScopeHash = (await preview(db, directory.credentials(), draft)).scopeHash;
    const ids = new RunCreateIdentities(draft, randomUUID(), null), changed = {...structuredClone(draft), userGoal: draft.userGoal + ' changed'};
    await db.exec('BEGIN'); const changedError = await expectAiError(insertRunIn(db, directory.credentials(), changed, null, ids), 'InvalidInput'); assert.equal(changedError.detail, 'AI 运行请求已变化，请重新准备');
    const sharedError = await expectAiError(insertRunIn(db, directory.credentials(), draft, [randomUUID(), randomUUID()], ids), 'InvalidInput'); assert.equal(sharedError.detail, 'AI 运行请求已变化，请重新准备');
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_runs')), 0n); await db.exec('ROLLBACK');
    await db.exec('BEGIN'); const first = await insertRunIn(db, directory.credentials(), draft, null, ids); await db.exec('ROLLBACK');
    await db.exec('BEGIN'); const second = await insertRunIn(db, directory.credentials(), draft, null, ids); await db.exec('COMMIT');
    assert.equal(first.id, second.id); assert.equal(first.sharedConversationId, second.sharedConversationId); assert.equal(first.sharedRequestId, second.sharedRequestId);
    assert.notEqual(first.sharedConversationId, null); assert.deepEqual(first.scopeItems.map(item => item.id), second.scopeItems.map(item => item.id));
  } finally {await db.close();}
});
test('prepared_run_rejects_changed_model_after_confirmed_rollback', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); try {
    const [anchor] = await insertSelectionSource(db), draft = selectionDraft(anchor); draft.confirmedScopeHash = (await preview(db, directory.credentials(), draft)).scopeHash;
    const ids = new RunCreateIdentities(draft, randomUUID(), null); await db.exec('BEGIN'); const first = await insertRunIn(db, directory.credentials(), draft, null, ids); await db.exec('ROLLBACK');
    await db.run("update ai_provider_settings set model_id = 'fixture-v2' where provider_id = 'fixture-generation'"); await db.exec('BEGIN');
    const error = await expectAiError(insertRunIn(db, directory.credentials(), draft, null, ids), 'InvalidInput'); assert.equal(error.detail, 'AI 模型配置已变化，请重新准备');
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_runs')), 0n); await db.exec('ROLLBACK');
    await db.run("update ai_provider_settings set model_id = 'fixture-v1' where provider_id = 'fixture-generation'"); await db.exec('BEGIN');
    const retried = await insertRunIn(db, directory.credentials(), draft, null, ids); await db.exec('COMMIT');
    assert.equal(first.id, retried.id); assert.equal(first.modelId, retried.modelId); assert.equal(first.sharedRequestId, retried.sharedRequestId);
  } finally {await db.close();}
});
test('guarded_creation_blocks_owner_when_commit_fails', async () => {
  const f = await guardedFixture(true); try {
    const guard = await f.owner.lock(); await guard.raw.exec(commitFault); const error = await expectAiError(insertRunGuarded(guard, f.credentials.credentials(), f.draft, null), 'RunCreationUnknown');
    const detail = error.detail; assert.ok(typeof detail === 'object' && detail !== null && 'runId' in detail); const runId = detail.runId; assert.ok(runId); assert.ok(typeof runId === 'string');
    assert.ok('sqliteCode' in detail && 'sqliteExtendedCode' in detail);
    assert.equal(detail.phase, 'commit'); assert.equal(detail.safeCause, 'sql_commit_outcome_unknown'); assert.equal(detail.priorCode, null);
    assert.notEqual(detail.sqliteCode, null); assert.notEqual(detail.sqliteExtendedCode, null); assert.equal(error.code(), 'data_operation_outcome_unknown'); assert.ok(error.userMessage().includes(runId));
    const wire = AiCommandError.from(error).toJSON(); assert.equal(wire.code, 'data_operation_outcome_unknown'); assert.equal(typeof wire.message, 'string'); assert.ok(requireJsonString(wire.message).includes(runId));
    assert.equal(guard.raw.inTransaction, false); await guard.close(); await assert.rejects(f.owner.lock(), 'unknown commit blocks further admission'); await closeDatabase(f.owner);
    const reopened = await Database.open(await openFixtureConnection(f.path), join(f.root, 'log')); await using closing = retainDatabase(reopened); await using held = await reopened.lock(); assert.equal(sqlInteger(await scalar(held.raw, 'select count(*) from ai_runs where id=?1', [runId])), 0n, 'the failed commit was rolled back on this fixture');
  } finally {await f.cleanup();}
});
test('guarded_creation_preserves_unknown_when_rollback_fails', async () => {
  const f = await guardedFixture(); try {
    const guard = await f.owner.lock(); await guard.raw.exec("create temp trigger fault_scope before insert on main.ai_scope_items\n         begin select raise(abort, 'fixture scope failure'); end;"); originalSql(guard.raw).authorizer(denyRollback);
    const error = await expectAiError(insertRunGuarded(guard, f.credentials.credentials(), f.draft, null), 'RunCreationUnknown');
    assert.ok(typeof error.detail === 'object' && error.detail !== null && 'phase' in error.detail); assert.equal(error.detail.phase, 'rollback'); assert.equal(error.detail.safeCause, 'sql_rollback_failed'); assert.equal(error.detail.priorCode, 'storage_error');
    assert.ok(error.userMessage().includes('原错误码：storage_error')); assert.equal(guard.raw.inTransaction, true); originalSql(guard.raw).authorizer(null); await guard.raw.exec('rollback');
    await guard.close(); await assert.rejects(f.owner.lock(), 'manual cleanup must not clear the recovery barrier'); await closeDatabase(f.owner);
    const reopened = await Database.open(await openFixtureConnection(f.path), join(f.root, 'log')); await using closing = retainDatabase(reopened); await using held = await reopened.lock(); assert.equal(sqlInteger(await scalar(held.raw, 'select count(*) from ai_runs')), 0n);
  } finally {await f.cleanup();}
});
test('commit_and_cleanup_failure_keep_the_original_sqlite_code', async () => {
  const f = await guardedFixture(true); try {
    const guard = await f.owner.lock(); await guard.raw.exec(commitFault); originalSql(guard.raw).authorizer(denyRollback);
    const error = await expectAiError(insertRunGuarded(guard, f.credentials.credentials(), f.draft, null), 'RunCreationUnknown');
    assert.ok(typeof error.detail === 'object' && error.detail !== null && 'phase' in error.detail); assert.ok('sqliteExtendedCode' in error.detail); assert.equal(error.detail.phase, 'commit'); assert.equal(error.detail.safeCause, 'sql_commit_unknown_cleanup_failed'); assert.equal(error.detail.sqliteExtendedCode, 787);
    const message = error.userMessage(); assert.ok(message.includes('sql_commit_unknown_cleanup_failed')); assert.ok(message.includes('SQLite 扩展码：787')); assert.ok(!message.includes('missing'));
    assert.equal(guard.raw.inTransaction, true); originalSql(guard.raw).authorizer(null); await guard.raw.exec('rollback'); await guard.close(); await assert.rejects(f.owner.lock());
  } finally {await f.cleanup();}
});
test('guarded_creation_preserves_confirmed_rejection_and_allows_later_creation', async () => {
  const f = await guardedFixture(); try {
    const scope = f.draft.confirmedScopeHash; f.draft.confirmedScopeHash = 'stale'; const guard = await f.owner.lock();
    await expectAiError(insertRunGuarded(guard, f.credentials.credentials(), f.draft, null), 'InvalidInput'); await guard.close();
    await using next = await f.owner.lock(); f.draft.confirmedScopeHash = scope; const run = await insertRunGuarded(next, f.credentials.credentials(), f.draft, null);
    assert.equal(run.taskKind, 'selection_explanation'); assert.notEqual(run.sharedRequestId, null); assert.equal(next.raw.inTransaction, false);
  } finally {await f.cleanup();}
});
