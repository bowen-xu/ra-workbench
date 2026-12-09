import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DataError} from '../../src/data-interface/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {SaveFailure, SaveOutcome} from '../../src/runtime-plugins/literature-catalog/save/error.mts';
import * as save from '../../src/runtime-plugins/literature-trace/service/save/errors.mts';
import * as metadata from '../../src/runtime-plugins/literature-trace/service/metadata/errors.mts';

const privateText = 'synthetic private SQL trigger payload';
function sql() {return Object.assign(new Error(privateText), {errno: 1811, code: 'SQLITE_CONSTRAINT_TRIGGER'});}

test('Trace converters retain foreign exception identity instead of inventing domain failures', () => {
  for (const foreign of [new Error('foreign failure'), Symbol('foreign'), null, {code: 'storage_error', message: privateText}]) {
    for (const convert of [save.storage, (cause: unknown) => metadata.committed(cause, 'paper', true)]) {
      assert.throws(() => convert(foreign), cause => cause === foreign);
    }
  }
});

test('save failure conversion preserves settlement and rollback evidence without exposing SQL text', () => {
  for (const outcome of [SaveOutcome.NotStarted, SaveOutcome.RolledBack, SaveOutcome.Unknown, SaveOutcome.Committed('paper')]) {
    const failure = SaveFailure.database(SafeDatabaseError.sql('statement', sql()), outcome);
    failure.rollbackError = SafeDatabaseError.sql('rollback', sql());
    const error = save.storage(failure);
    assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'storage_error');
    assert.equal(error.saveOutcome, outcome); assert.equal(error.saveRollbackError, failure.rollbackError);
    assert.equal(error.saveDatabaseError, failure.cause.diagnostic);
    assert.equal(JSON.stringify(error.toJSON()).includes(privateText), false);
  }
});

test('save owner factory preserves SQLite codes and removes its private failure owner', () => {
  const safe = SafeDatabaseError.ownerSql(sql());
  assert.equal(safe.code, 'storage_error'); assert.equal(safe.phase, 'owner'); assert.equal(safe.safeCause, 'owner_sql_failed');
  assert.equal(safe.sqliteCode, 'ConstraintViolation'); assert.equal(safe.sqliteExtendedCode, 1811);
  assert.equal(safe.originalSqlFailure, null);
  const error = save.ownerFailure(new DataError('Sql', '', sql()));
  assert.deepEqual(error.saveDatabaseError, safe);
  assert.equal(JSON.stringify(error.toJSON()).includes(privateText), false);
});

test('committed metadata preserves original operation and first-save evidence', () => {
  const error = NativeHostError.forProfile(NativeProfile.SourceTrace, 'not_found', 'missing');
  const committed = metadata.committed(error, 'paper', true);
  assert.equal(committed, error); assert.equal(committed.code, 'not_found');
  assert.deepEqual(committed.literatureMetadata?.outcome, {state: 'committed'});
  assert.equal(committed.literatureMetadata?.itemId, 'paper');
  assert.deepEqual(committed.literatureMetadata?.firstSave, SaveOutcome.Committed('paper'));
});
