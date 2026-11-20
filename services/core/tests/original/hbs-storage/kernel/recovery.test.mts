// Original hbs_storage/kernel_tests/recovery.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {mkdtemp, rm} from 'node:fs/promises'; import {tmpdir} from 'node:os'; import {join} from 'node:path';
import {Database} from '../../../../src/data-interface/database.mts'; import {runMut} from '../../../../src/data-interface/guarded-transaction.mts';
import {BoundaryError, type HbsNeed, type Outcome} from '../../../../src/hbs-storage/boundary.mts';
import {commitWith, read} from '../../../../src/hbs-storage/index.mts';
import {sqlite3, openDatabase, migrate, count, type JsonValue} from '../fixture.mts'; import {Sources, seeded, request} from './fixture.mts';
async function dropDatabase(database: Database): Promise<void> {assert.ok(database.owner); await database.owner.close(false); await database.raw.run(sql => sql.close());}
test('denied_rollback_returns_no_pause_and_blocks_original_database_log_owner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hbs-rollback-')), path = join(root, 'data.sqlite'), log = join(root, 'log'); t.after(() => rm(root, {recursive: true, force: true}));
  const sql = await openDatabase(path); await migrate(sql); const [id, before] = await seeded(sql), database = await Database.open(sql, log), sources = new Sources(); sources.ready = false;
  const guard = await database.lock();
  try {
    assert.ok('authorizer' in guard.raw && typeof guard.raw.authorizer === 'function');
    guard.raw.authorizer({default: 'allow', deny: [{action: sqlite3.TRANSACTION, arg1: 'ROLLBACK'}]});
    const result = await runMut(guard, async db => {
      let value: Outcome<JsonValue, BoundaryError<HbsNeed>>;
      try {value = {ok: true, value: await commitWith(sources, db, 'structured', id, request(before))};} catch (error) {assert.ok(error instanceof BoundaryError); value = {ok: false, error};}
      return {value, unknown: !value.ok && value.error.kind === 'failure' && value.error.failure.needsRecovery()};
    });
    assert.equal(result.ok, false); if (result.ok) assert.fail('uncertain rollback must not escape as Need');
    assert.equal(result.error.kind, 'failure'); const failure = result.error.failure; assert.equal(failure.outcome, 'unknown'); assert.notEqual(failure.rollbackError, null); assert.equal(failure.needsRecovery(), true); assert.equal(guard.raw.inTransaction, true); assert.equal(sources.policy.calls, 0n);
  } finally {await guard.close();}
  await assert.rejects(database.lock()); await dropDatabase(database);
  const reopened = await Database.open(await openDatabase(path), log), next = await reopened.lock();
  try {assert.deepEqual(await read(next.raw, 'structured', id), before); assert.equal(await count(next.raw, 'select count(*) from hbs_commit_receipts'), 0n);} finally {await next.close(); await dropDatabase(reopened);}
});
test('policy_unwind_is_fenced_by_existing_guard_and_cold_reopen_keeps_original_authority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hbs-unwind-')), path = join(root, 'data.sqlite'), log = join(root, 'log'); t.after(() => rm(root, {recursive: true, force: true}));
  const sql = await openDatabase(path); await migrate(sql); const [id, before] = await seeded(sql), database = await Database.open(sql, log), sources = new Sources(); sources.policy.panic = true;
  const guard = await database.lock();
  try {await assert.rejects(runMut(guard, async db => ({value: await commitWith(sources, db, 'structured', id, request(before)), unknown: false})));} finally {await guard.close();}
  await assert.rejects(database.lock()); await dropDatabase(database);
  const reopened = await Database.open(await openDatabase(path), log), next = await reopened.lock();
  try {assert.deepEqual(await read(next.raw, 'structured', id), before);} finally {await next.close(); await dropDatabase(reopened);}
});
