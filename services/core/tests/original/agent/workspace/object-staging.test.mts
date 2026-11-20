import {observeSql} from '../../../../src/storage/sql-authorizer.mts';
// Four complete original workspace/object_staging/tests.rs tests; original fault SQL kept verbatim.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {stage, recover, registered, StagingError} from '../../../../src/agent/workspace/object-staging.mts';
import {Fixture, sqlite3, version} from './object-staging-fixture.mts';
const error = (kind: StagingError['kind']) => (cause: unknown): boolean => cause instanceof StagingError && cause.kind === kind;
const bytes = Buffer.from('synthetic object');
test('failed_object_registration_commit_fences_the_managed_data_owner', async () => {
  await using fixture = await Fixture.new(`pragma foreign_keys=on;
      create table test_staging_parent(id integer primary key);
      create table test_staging_child(parent_id integer references test_staging_parent(id) deferrable initially deferred);
      create trigger test_staging_commit after insert on content_objects begin insert into test_staging_child(parent_id) values (1); end;`);
  const v = version(bytes, false); await assert.rejects(stage(fixture.store, fixture.objects, v, bytes), error('RecoveryRequired'));
  await assert.rejects(fixture.database.lock(), 'a failed commit must fence subsequent admission'); assert.equal(await fixture.pending(v.sha256), 1n);
  await fixture.reopen(); const guard = await fixture.database.lock(); try {await guard.raw.exec('drop trigger test_staging_commit');} finally {await guard.close();}
  assert.deepEqual(await recover(fixture.store), [1n, 0n]); assert.ok(await registered(fixture.store, v) !== null);
});
test('failed_object_registration_rollback_fences_the_managed_data_owner', async () => {
  await using fixture = await Fixture.new("create trigger test_staging_insert before insert on content_objects begin select raise(abort,'synthetic insert failure'); end;");
  const guard = await fixture.database.lock(); try {
    // Original authorizer: deny only TransactionOperation::Rollback; allow every other action.
    await observeSql(guard.raw,[{action:sqlite3.TRANSACTION,argument1:'ROLLBACK',decision:'deny'}]);
  } finally {await guard.close();}
  const v = version(bytes, false); await assert.rejects(stage(fixture.store, fixture.objects, v, bytes), error('RecoveryRequired'));
  await assert.rejects(fixture.database.lock(), 'a failed rollback must fence subsequent admission'); assert.equal(await fixture.pending(v.sha256), 1n);
});
test('known_registration_failure_rolls_back_without_fencing_and_can_recover', async () => {
  await using fixture = await Fixture.new("create trigger test_staging_insert before insert on content_objects begin select raise(abort,'synthetic insert failure'); end;");
  const v = version(bytes, false); await assert.rejects(stage(fixture.store, fixture.objects, v, bytes), error('Storage'));
  const guard = await fixture.database.lock(); try {await guard.raw.exec('drop trigger test_staging_insert');} finally {await guard.close();}
  assert.deepEqual(await recover(fixture.store), [1n, 0n]); assert.ok(await registered(fixture.store, v) !== null);
});
test('recovery_reports_an_unconfirmed_commit_instead_of_counting_it_as_a_regular_failure', async () => {
  await using fixture = await Fixture.new(`pragma foreign_keys=on;
      create table test_staging_parent(id integer primary key);
      create table test_staging_child(parent_id integer references test_staging_parent(id) deferrable initially deferred);
      create trigger test_staging_insert before insert on content_objects begin select raise(abort,'synthetic insert failure'); end;`);
  const v = version(bytes, false); await assert.rejects(stage(fixture.store, fixture.objects, v, bytes), error('Storage'));
  const guard = await fixture.database.lock(); try {await guard.raw.exec(`drop trigger test_staging_insert;
      create trigger test_staging_commit after insert on content_objects begin insert into test_staging_child(parent_id) values (1); end;`);} finally {await guard.close();}
  await assert.rejects(recover(fixture.store), error('RecoveryRequired')); await assert.rejects(fixture.database.lock());
});
