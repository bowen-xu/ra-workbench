import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture, intent, fence, paper, snapshot, contextHash, conversation} from './paper-prepare-replay-fixture.mts';
import {Error as ReadingError} from '../../src/agent/reading-submission.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import {StaticPaperContextReader} from '../../src/agent/reading-context.mts';
import * as readingContext from '../../src/agent/reading-context.mts';
import {mapError, previewFailure} from '../../src/data-interface/sql-immediate/paper-prepare.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {RetrievalSelection} from '../../src/agent/retrieval-context.mts';
function failed(cause: unknown, kind: SqlImmediateFailure['kind'], reason: string): boolean {
  return cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof SqlImmediateFailure
    && cause.failure.error.kind === kind && cause.failure.error.diagnostic()?.safeCause === reason;
}

test('original structured submission failures keep their SQL class, operation and exact large fence', () => {
  const command = intent(), cases = [['InvalidInput','Invalid','invalid_input'],['Unbound','Invalid','unbound'],['Conflict','Conflict','conflict'],['ModelUnavailable','Unavailable','model_unavailable'],
    ['Budget','Invalid','budget'],['Unavailable','Unavailable','unavailable'],['OutcomeUnknown','Corrupt','nested_unknown'],['Storage','Corrupt','nested_storage'],['Source','Corrupt','nested_source_failure']] as const;
  for (const [kind, sql, reason] of cases) {const error = mapError(command, fence, new ReadingError(kind)); assert.equal(error.kind, sql); assert.equal(error.diagnostic()?.safeCause, 'paper_preparation_' + reason); assert.equal(error.diagnostic()?.operationId, command.operation()); assert.equal(error.diagnostic()?.sqlFence, fence.position.toString());}
});

test('all SDK preview error variants use the original finite mapping and unknown values retain identity', () => {
  const command = intent();
  for (const [cause, kind, reason] of [['invalidInput','Invalid','paper_preparation_invalid_input'],['conflict','Conflict','paper_preparation_conflict'],['budget','Invalid','paper_preparation_budget'],['unavailable','Unavailable','paper_preparation_unavailable'],['corrupt','Corrupt','paper_prepare_snapshot_invalid']] as const) {
    assert.equal(readingContext.isPaperContextError(cause), true); const error = previewFailure(command, fence, cause); assert.equal(error.kind, kind); assert.equal(error.diagnostic()?.safeCause, reason);
  }
  const unexpected = new Error('unexpected callback failure'); assert.equal(readingContext.isPaperContextError(unexpected), false);
  assert.throws(() => previewFailure(command, fence, unexpected), cause => cause === unexpected); assert.throws(() => mapError(command, fence, unexpected), cause => cause === unexpected);
});

test('absence of both a receipt and a submission returns null without asking a source', async t => {
  const f = await fixture(t); assert.equal(await f.database.replayPaperPrepareWithReader(intent(), f.reader), null); assert.equal(f.state.reads, 0); assert.deepEqual(f.observations, []);
});

for (const bigint of [false, true]) test('paper preparation and receipt replay retain source scope with ' + (bigint ? 'BigInt' : 'mixed') + ' SQLite integers', async t => {
  const f = await fixture(t, bigint), command = intent(), [record, receipt] = await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  assert.equal(receipt.replayed, false); const replay = await f.database.replayPaperPrepareWithReader(command, f.reader); assert.ok(replay);
  assert.deepEqual(replay[0], record); assert.equal(replay[1].replayed, true); assert.equal(f.observations[0]?.scope?.[0], record.turn_id); assert.equal(f.observations[0]?.grants, true);
  const status = await f.database.paperPrepareStatusWithReader(command, f.reader); assert.equal(status.kind, 'committed'); assert.equal(f.state.reads, 4);
  assert.equal(f.sql.inTransaction, false);
});

test('explicit static source uses the same real preparation, replay and status adapters', async t => {
  const f = await fixture(t), command = intent(), [record] = await f.database.preparePaperWithReceipt(command, f.paperSource);
  const replay = await f.database.replayPaperPrepareWithReceipt(command, f.selected); assert.ok(replay); assert.deepEqual(replay[0], record);
  assert.equal((await f.database.paperPrepareStatus(command, f.selected)).kind, 'committed');
});

test('real image objects and metadata preserve the complete original image manifest on replay', async t => {
  const f = await fixture(t, true), {bytes, hash} = await f.image(), command = intent();
  await f.database.preparePaperWithReader(command, f.paperSource, f.reader); const result = await f.database.replayPaperPrepareWithReader(command, f.reader); assert.ok(result);
  assert.deepEqual(f.observations[0]?.images, [{source_id: 'picture-source', content_sha256: hash, media_type: 'image/png', byte_size: BigInt(bytes.length), ordinal: 0}]);
});

test('a BigInt orphaned scope is corruption even when no submission or receipt exists', async t => {
  const f = await fixture(t, true), command = intent();
  await f.sql.exec('pragma foreign_keys=off');
  await f.sql.run('insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,?4,?5,?6)', conversation, command.operation(), randomUUID(), paper, snapshot, contextHash);
  await f.sql.exec('pragma foreign_keys=on'); f.expectRecovery();
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => failed(cause, 'Corrupt', 'paper_prepare_orphaned_data')); assert.equal(f.state.reads, 0);
});

test('changed persisted scope rejects a previously committed preparation', async t => {
  const f = await fixture(t), command = intent(); await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  await f.sql.run('update agent_paper_submission_scopes set context_hash=?1', 'b'.repeat(64)); f.expectRecovery();
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => failed(cause, 'Corrupt', 'paper_prepare_result_invalid'));
});

test('missing original turn grants cannot be accepted as a committed replay', async t => {
  const f = await fixture(t), command = intent(); await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  await f.sql.exec('delete from agent_turn_resource_grants'); f.expectRecovery();
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => failed(cause, 'Corrupt', 'paper_prepare_result_invalid'));
});

test('invalid scope column types retain the SQL read failure phase without inventing a SQLite code', async t => {
  const f = await fixture(t), command = intent(); await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  await f.sql.run('update agent_paper_submission_scopes set context_hash=?1', Buffer.alloc(64, 0x61));
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => {
    assert.ok(cause instanceof Flow); const error = cause.failure.error; assert.ok(error instanceof SqlImmediateFailure); assert.equal(error.kind, 'Unavailable');
    assert.equal(error.diagnostic()?.phase, 'paper-prepare-scope'); assert.equal(error.diagnostic()?.sqliteExtendedCode, null); return true;
  });
});

test('actual SQL denial preserves safe status and the original operation identity', async t => {
  const f = await fixture(t), command = intent(); await observeSql(f.sql, [{action: sqlite3.READ, argument1: 'agent_submissions', decision: 'deny'}]);
  try {await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => {
    assert.ok(cause instanceof Flow); const error = cause.failure.error; assert.ok(error instanceof SqlImmediateFailure); assert.equal(error.kind, 'Unavailable'); assert.equal(error.diagnostic()?.operationId, command.operation()); assert.equal(error.diagnostic()?.sqliteExtendedCode, 23); return true;
  });} finally {await observeSql(f.sql, null);}
});

test('finite preview conflicts keep their domain class after reading the stored observation', async t => {
  const f = await fixture(t), command = intent(); await f.database.preparePaperWithReader(command, f.paperSource, f.reader); f.state.error = 'conflict';
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => failed(cause, 'Conflict', 'paper_preparation_conflict')); assert.equal(f.sql.inTransaction, false);
});

test('unknown source exceptions stay intact at the selected static reader boundary', async t => {
  const f = await fixture(t), expected = new Error('unexpected source failure'); f.state.error = expected;
  await assert.rejects(new StaticPaperContextReader(f.selected).preview(f.sql, {paperId: paper, snapshotId: snapshot, expectedContextHash: contextHash}), cause => cause === expected);
});

test('a replay source pause releases the actual SQL owner before a later retry', {timeout: 30000}, async t => {
  const f = await fixture(t), command = intent(); await f.database.preparePaperWithReader(command, f.paperSource, f.reader); f.state.pause = true;
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => cause instanceof Flow && cause.kind === 'need' && cause.need.kind === 'resources');
  assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async guard => {await guard.raw.get('select 1');});
  assert.ok(await f.database.replayPaperPrepareWithReader(command, f.reader));
});

test('the selected static retrieval adapter reports the SDK unavailable variant when no source exists', async t => {
  const f = await fixture(t);
  await assert.rejects(new StaticPaperContextReader(f.selected).retrieval(f.sql, null, new RetrievalSelection('trace', 'query'), paper, snapshot), cause => cause instanceof Flow && cause.kind === 'fail' && cause.failure.error === 'unavailable');
});

test('changed persisted user-input DTOs cannot pass the original replay comparison', async t => {
  const f = await fixture(t), command = intent(), [record] = await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  const changed = {...record.input, userInput: []};
  await f.sql.run('update agent_submissions set input_json=?1', Buffer.from(SubmissionInputSerde.encode(changed)).toString('utf8')); f.expectRecovery();
  await assert.rejects(f.database.replayPaperPrepareWithReader(command, f.reader), cause => failed(cause, 'Corrupt', 'paper_prepare_result_invalid'));
});

test('paper receipt and frozen source identity survive a cold database reopen', async t => {
  const f = await fixture(t), command = intent(), [record] = await f.database.preparePaperWithReader(command, f.paperSource, f.reader);
  await f.reopen(); const replay = await f.database.replayPaperPrepareWithReader(command, f.reader); assert.ok(replay);
  assert.equal(replay[1].replayed, true); assert.deepEqual(replay[0], record); assert.equal((await f.database.paperPrepareStatusWithReader(command, f.reader)).kind, 'committed');
});
