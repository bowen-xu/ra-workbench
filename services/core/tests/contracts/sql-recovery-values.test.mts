import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {integer, optionalInteger, unsignedInteger, text, optionalText} from '../../src/storage/sql-values.mts';
import {integer as aiInteger} from '../../src/ai/sql-values.mts';
import {loadLegacyIn, loadTurnsIn} from '../../src/agent/paper-migration.mts';
import {strandedCandidates, sharedCandidateCompleted, type RecoveryStatements} from '../../src/ai/candidate-recovery.mts';
import {StorageError} from '../../src/storage/error.mts';
import {turnPayloads} from '../../src/agent/paper-migration/events.mts';
import {EventPayloadSerde} from '@research-assistant/agent-core/protocol';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrateThrough} from '../../../../tests/integration/data-migration-original-fixture.mts';
import {HISTORY_SQL} from '../original/agent/paper-migration-original/history-sql.mts';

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

async function legacyDatabase(t: TestContext) {
  const db = await openFixtureConnection(); t.after(async () => {if (db.open) await db.close();});
  await migrateThrough(db, 217);
  for (const statement of HISTORY_SQL.slice(0, 5)) await db.run(statement);
  return db;
}

for (const mode of ['number', 'mixed', 'bigint'] as const) test(`original legacy SQL rows decode directly in ${mode} integer mode`, async t => {
  const db = await legacyDatabase(t); db.configure('integerMode', mode);
  const sessions = await loadLegacyIn(db, 'paper');
  assert.equal(sessions.length, 1); const session = sessions[0]; assert.ok(session);
  assert.equal(session.id, 'legacy-session'); assert.equal(session.title, 'Old reading');
  assert.equal(session.context_snapshot_id, null); assert.equal(session.source_workflow_revision, null);
  const turns = await loadTurnsIn(db, session.id);
  assert.deepEqual(turns.map(turn => [turn.id, turn.ordinal, turn.input_tokens, turn.output_tokens]), [
    ['legacy-turn', 0n, 5n, 4n], ['legacy-turn-2', 1n, 6n, 5n],
  ]);
  assert.equal(db.integerMode, mode);
  if (mode !== 'number') {
    await db.run("update paper_ai_reading_turns set input_tokens=?1, output_tokens=null, user_message=?2 where id='legacy-turn'", [9007199254740993n, '保留\0原文🧪']);
    const restored = (await loadTurnsIn(db, session.id))[0]; assert.ok(restored);
    assert.equal(restored.input_tokens, 9007199254740993n); assert.equal(restored.output_tokens, null);
    assert.equal(restored.user_message, '保留\0原文🧪');
    const payloads = turnPayloads(session.id, restored);
    assert.ok(payloads.some(payload => payload.type === 'itemStarted' && payload.kind.type === 'userMessage'));
    assert.ok(payloads.some(payload => payload.type === 'itemStarted' && payload.kind.type === 'assistantMessage'));
    for (const payload of payloads) {
      assert.deepEqual(EventPayloadSerde.decode(EventPayloadSerde.encode(payload)), payload);
      assert.ok(decodeJsonValue(EventPayloadSerde.encode(payload)) !== null);
    }
  }
  await db.exec("update paper_ai_reading_sessions set title=x'00' where id='legacy-session'");
  await assert.rejects(loadLegacyIn(db, 'paper'), TypeError);
});

test('candidate recovery keeps ordinal duplicate columns and exact token values through the physical driver', async t => {
  const db = await sqlite3.open(':memory:'); t.after(() => db.close()); db.configure('integerMode', 'mixed');
  const sql = `select 'candidate' as duplicate,'run' as duplicate,'overview','portrait','failed',null,null,'provider','model',null,'scope',9007199254740993,null,'original-hash','revision-hash','{}'`;
  const statements: RecoveryStatements = {candidates: sql, targets: '', runStage: '', run: '', attempt: '', turn: '', concept: '', workflow: '', audit: ''};
  const candidates = strandedCandidates(db, statements), candidate = candidates[0]; assert.ok(candidate);
  assert.equal(candidates.length, 1); assert.equal(candidate.candidateId(), 'candidate');
  assert.equal(candidate.record.runId, 'run'); assert.equal(candidate.record.inputTokens, 9007199254740993n);
  assert.equal(candidate.record.outputTokens, null);
  assert.deepEqual(candidate.input(), {taskKind: 'overview', candidateKind: 'portrait', originalPayloadHash: 'original-hash', revisionPayloadHash: 'revision-hash', payloadJson: '{}'});
  assert.equal(await sharedCandidateCompleted(db, 'candidate'), true);
  assert.throws(() => strandedCandidates(db, {...statements, candidates: sql.replace('9007199254740993', "'9007199254740993'")}), cause => cause instanceof StorageError && cause.kind === 'Database');
});
