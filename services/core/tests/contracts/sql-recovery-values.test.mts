import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {integer, optionalInteger, unsignedInteger, text, optionalText} from '../../src/storage/sql-values.mts';
import {integer as aiInteger} from '../../src/ai/sql-values.mts';
import {strandedCandidates, sharedCandidateCompleted, type RecoveryStatements} from '../../src/ai/candidate-recovery.mts';
import {StorageError} from '../../src/storage/error.mts';

test('SQLite numeric readers retain lossless ranges and reject text, absent and non-integral cells', () => {
  for (const value of [0, 5, -1, 9007199254740991, 0n, -9223372036854775808n, 9223372036854775807n]) assert.equal(integer(value), BigInt(value));
  assert.equal(integer(9007199254740993n), 9007199254740993n);
  assert.equal(unsignedInteger(9223372036854775807n), 9223372036854775807n);
  assert.equal(optionalInteger(null), null); assert.equal(optionalText(null), null);
  assert.equal(text('原始\0内容'), '原始\0内容');
  for (const value of ['1', null, undefined, true, {}, [], 1.5, -0, NaN, Infinity, 9007199254740992, 9223372036854775808n]) {
    assert.throws(() => integer(value)); assert.throws(() => aiInteger({value}, 'value'));
  }
  for (const value of [-1, -1n, 9223372036854775808n]) assert.throws(() => unsignedInteger(value));
  for (const value of [undefined, 1, 1n, Buffer.from('text')]) assert.throws(() => text(value));
});

test('candidate recovery keeps ordinal duplicate columns and exact token values through the physical driver', async t => {
  const db = await sqlite3.open(':memory:'); t.after(() => db.close()); db.configure('integerMode', 'mixed');
  const sql = `select 'candidate' as duplicate,'run' as duplicate,'overview','portrait','failed',null,null,'provider','model',null,'scope',9007199254740993,null,'original-hash','revision-hash','{}'`;
  const statements: RecoveryStatements = {candidates: sql, targets: '', runStage: '', run: '', attempt: '', turn: '', concept: '', workflow: '', audit: ''};
  const candidates = await strandedCandidates(db, statements), candidate = candidates[0]; assert.ok(candidate);
  assert.equal(candidates.length, 1); assert.equal(candidate.candidateId(), 'candidate');
  assert.equal(candidate.record.runId, 'run'); assert.equal(candidate.record.inputTokens, 9007199254740993n);
  assert.equal(candidate.record.outputTokens, null);
  assert.deepEqual(candidate.input(), {taskKind: 'overview', candidateKind: 'portrait', originalPayloadHash: 'original-hash', revisionPayloadHash: 'revision-hash', payloadJson: '{}'});
  assert.equal(await sharedCandidateCompleted(db, 'candidate'), true);
  await assert.rejects(() => strandedCandidates(db, {...statements, candidates: sql.replace('9007199254740993', "'9007199254740993'")}), cause => cause instanceof StorageError && cause.kind === 'Database');
});
