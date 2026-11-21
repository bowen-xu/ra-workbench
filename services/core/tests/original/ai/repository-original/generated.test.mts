import {originalSql, Authorization, type AuthContext} from "../../sqlite-hooks.mts";
/** All original candidate_repository/generated/tests.rs failure/fencing bodies. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {closeDatabase, retainDatabase} from '../../agent/catalog-child-original/sql-fixture.mts';
import {sqlInteger} from '../../sqlite-values.mts';

import {Database} from '../../../../src/data-interface/database.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {savePreparedCandidateGuarded} from '../../../../src/ai/candidate-repository/generated.mts';
import {insertSelectionSource, seed, prepare, selectionPayload, json, scalar, expectAiError} from './fixture.mts';
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'candidate-owner-original-')), path = join(root, 'data.sqlite'), connection = await openFixtureConnection(path); await migrate(connection);
  const [anchor] = await insertSelectionSource(connection), [run, bundle] = await seed(connection, anchor), prepared = prepare(bundle, json(selectionPayload('private candidate result')));
  return {root, path, owner: await Database.open(connection, join(root, 'log')), run: run.id, bundle, prepared};
}
test('candidate_commit_failure_blocks_the_original_owner_and_reopens_without_a_candidate', async () => {
  const f = await fixture(); try {
    const guard = await f.owner.lock(); originalSql(guard.raw).commitHook(() => true);
    const error = await expectAiError(savePreparedCandidateGuarded(guard, f.run, f.bundle, f.prepared)); assert.equal(error.code(), 'data_operation_outcome_unknown');
    for (const part of [f.run, 'commit', 'storage_error']) assert.ok(error.message.includes(part)); assert.ok(!error.message.includes('private candidate result'));
    await guard.close(); await assert.rejects(f.owner.lock()); await closeDatabase(f.owner);
    const reopened = await Database.open(await openFixtureConnection(f.path), join(f.root, 'log')); await using closing = retainDatabase(reopened); await using held = await reopened.lock();
    assert.equal(sqlInteger(await scalar(held.raw, 'select count(*) from ai_candidates where run_id=?1', [f.run])), 0n);
  } finally {await closeDatabase(f.owner); await rm(f.root, {recursive: true, force: true});}
});
test('candidate_failed_rollback_retains_safe_causes_and_fences_the_original_owner', async () => {
  const f = await fixture(); try {
    const guard = await f.owner.lock(); originalSql(guard.raw).authorizer((context: AuthContext) => {
      const action = context.action; return action.kind === 'Insert' && action.tableName === 'ai_candidate_revisions' || action.kind === 'Transaction' && action.operation === 'Rollback' ? Authorization.Deny : Authorization.Allow;
    });
    const error = await expectAiError(savePreparedCandidateGuarded(guard, f.run, f.bundle, f.prepared)); assert.equal(error.code(), 'data_operation_outcome_unknown');
    for (const part of [f.run, 'rollback', 'sqlite_operation_failed']) assert.ok(error.message.includes(part)); assert.ok(!error.message.includes('private candidate result'));
    await guard.close(); await assert.rejects(f.owner.lock()); await closeDatabase(f.owner);
    const reopened = await Database.open(await openFixtureConnection(f.path), join(f.root, 'log')); await using closing = retainDatabase(reopened); await using held = await reopened.lock(); assert.equal(sqlInteger(await scalar(held.raw, 'select count(*) from ai_candidates where run_id=?1', [f.run])), 0n);
  } finally {await closeDatabase(f.owner); await rm(f.root, {recursive: true, force: true});}
});
