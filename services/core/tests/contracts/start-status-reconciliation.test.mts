import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {fixture, conversation, operation} from './context-prepare-replay-fixture.mts';
import {preview} from '../../src/agent/context-session.mts';
import {insertInSql} from '../../src/agent/repository/submissions.mts';
import * as queue from '../../src/agent/repository/input-queue.mts';
import {QueueEditIntent} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {executeEdit, readEditStatus} from '../../src/agent/queue-contract/operation.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {integer} from '../../src/agent/repository/journal.mts';
import {JournalCommand} from '../../src/data-interface/journal/command.mts';
const manuscript = '10000000-0000-4000-8000-000000000009';
const model = {providerId: 'fixture', modelId: 'synthetic', revision: null};
function input(): SubmissionInput {return {text: 'frozen', userInput: [], skillInstructions: [], model, reasoningEffort: null, serviceTier: null, remoteCompactionV2: null, context: [{sourceId: 'manuscript', kind: 'manuscript', resourceId: manuscript, revision: 'synthetic:1', anchor: JSON.stringify({manuscriptId: manuscript}), text: 'synthetic manuscript'}], instructions: [], instructionConfigs: [], skills: []};}
async function stored(t: TestContext, queued = false) {
  const f = await fixture(t), id = randomUUID(); let record: SubmissionRecord;
  record = await f.database.withGuard(async guard => {
    await guard.raw.exec('BEGIN IMMEDIATE');
    try {
      let saved: SubmissionRecord;
      if (queued) {
        await queue.applyInTxSql(guard.raw, conversation, randomUUID(), 0n, {kind: 'add', input: {id, text: 'frozen', userInput: [], origin: null}}, async () => {});
        await queue.applyInTxSql(guard.raw, conversation, randomUUID(), 1n, {kind: 'prepare', id}, async () => {});
        [saved] = await queue.admitInTx(guard.raw, conversation, operation, 2n, id, input(), [], false, async () => {});
      } else saved = await insertInSql(guard.raw, conversation, operation, input());
      await guard.raw.exec('COMMIT'); return saved;
    } finally {if (guard.raw.inTransaction) await guard.raw.exec('ROLLBACK');}
  });
  return {f, record, writing: {conversationId: conversation, manuscriptId: manuscript, requestId: operation, contextSnapshotId: record.context_snapshot_id, model, compactRevision: null}, queued: {conversationId: conversation, manuscriptId: manuscript, inputId: id, requestId: operation, expectedRevision: 2n, contextSnapshotId: record.context_snapshot_id, model, mode: 'deepSeekNonThinking' as const}};
}
async function pending(f: Awaited<ReturnType<typeof fixture>>) {
  const count = integer((await f.sql.get('select durable_count from agent_conversations where id=?1', conversation))?.durable_count);
  const request = randomUUID(), event = AgentEvent.new(conversation, count + 1n, 0n, request, {type: 'turnStarted', taskKind: 'regular', turnId: randomUUID(), contextSnapshotId: randomUUID(), model});
  await f.database.write(JournalCommand.new(conversation, randomUUID(), count, [event], null, 1790000000000n), {});
}

test('public queue edit and status use the same retained owner and frozen result', async t => {
  const f = await fixture(t); await using retention = new WorkerRetention();
  const command = new QueueEditIntent(conversation, operation, 0n, null, {kind: 'context'}, {kind: 'add', input: {id: randomUUID(), text: 'frozen', userInput: [], origin: null}});
  const result = await executeEdit(f.store, command, retention); assert.equal(result.revision(), 1n);
  await executeEdit(f.store, new QueueEditIntent(conversation, randomUUID(), 1n, null, {kind: 'context'}, {kind: 'pause'}), retention);
  const status = await readEditStatus(f.store, command, retention); assert.equal(status.status.type, 'committed'); if (status.status.type === 'committed') assert.equal(status.status.queue.revision, 1n);
});
test('writing preparation remains historical and pending history is not drained by inspection', async t => {
  const {f, writing} = await stored(t); let status = await f.database.inspectWritingStart(writing); assert.equal(status.kind, 'confirmed'); if (status.kind === 'confirmed') assert.equal(status.fact.kind, 'Prepared');
  await pending(f); status = await f.database.inspectWritingStart(writing); assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') assert.equal(status.detail.safeCause, 'writing_start_pending_history_unconfirmed');
  assert.equal((await f.sql.get('select durable_count from agent_conversations where id=?1', conversation))?.durable_count, 0);
});
test('writing start preserves its original terminal outcome even with a later accepted suffix', async t => {
  const {f, record, writing} = await stored(t); await f.history(preview(record), true); await pending(f);
  const status = await f.database.inspectWritingStart(writing); assert.equal(status.kind, 'confirmed'); if (status.kind === 'confirmed') {assert.equal(status.fact.kind, 'Started'); if (status.fact.kind === 'Started') assert.equal(status.fact.outcome, 'completed');}
});
test('queued start preserves its original terminal outcome even with a later accepted suffix', async t => {
  const {f, record, queued} = await stored(t, true); await f.history(preview(record), true); await pending(f);
  const status = await f.database.inspectQueueStart(queued); assert.equal(status.kind, 'confirmed'); if (status.kind === 'confirmed') {assert.equal(status.fact.kind, 'Started'); if (status.fact.kind === 'Started') assert.equal(status.fact.outcome, 'completed');}
});
test('writing and queued identity failures retain the canonical safe cause and request', async t => {
  const {f, writing, queued} = await stored(t, true);
  for (const status of [await f.database.inspectWritingStart({...writing, contextSnapshotId: randomUUID()}), await f.database.inspectQueueStart({...queued, contextSnapshotId: randomUUID()})]) {assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') {assert.ok(status.detail.safeCause.endsWith('_intent_mismatch')); assert.equal(status.detail.operationId, operation);}}
});
test('a blocked owner cannot report a missing writing or queued start as confirmed absence', async t => {
  const f = await fixture(t); f.expectRecovery(); const owner = f.database.owner; assert.ok(owner); await owner.materializeGuard(async guard => {guard.block();});
  const common = {conversationId: conversation, requestId: operation, contextSnapshotId: randomUUID(), manuscriptId: manuscript, model};
  for (const status of [await f.database.inspectWritingStart({...common, compactRevision: null}), await f.database.inspectQueueStart({...common, inputId: randomUUID(), expectedRevision: 0n, mode: 'deepSeekNonThinking'})]) {assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') assert.equal(status.detail.safeCause, 'owner_blocked_receipt_unconfirmed');}
});
test('a closed owner retains uncertainty about a missing writing or queued start', async t => {
  const f = await fixture(t); await f.database.shutdown();
  const common = {conversationId: conversation, requestId: operation, contextSnapshotId: randomUUID(), manuscriptId: manuscript, model};
  for (const status of [await f.database.inspectWritingStart({...common, compactRevision: null}), await f.database.inspectQueueStart({...common, inputId: randomUUID(), expectedRevision: 0n, mode: 'deepSeekNonThinking'})]) {assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') assert.equal(status.detail.safeCause, 'owner_closed_receipt_unconfirmed');}
});
test('paper start observes missing, running and terminal history through the original scoped record', async t => {
  const {f, record} = await stored(t), paper = randomUUID(), snapshot = randomUUID(), hash = 'a'.repeat(64);
  await f.sql.run("insert into bibliographic_items(id,item_type,created_at,updated_at) values(?1,'document','now','now')", paper);
  await f.sql.run("insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values(?1,?2,?3,1,'now')", snapshot, paper, hash);
  await f.sql.run('insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,?4,?5,?6)', conversation, operation, record.turn_id, paper, snapshot, hash);
  const request = {conversationId: conversation, requestId: operation, paperId: paper, paperContextSnapshotId: snapshot, contextSnapshotId: record.context_snapshot_id, model, mode: 'deepSeekNonThinking' as const};
  let status = await f.database.inspectPaperStart(request); assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') assert.equal(status.detail.safeCause, 'paper_start_worker_unconfirmed');
  await f.history(preview(record)); status = await f.database.inspectPaperStart(request); assert.equal(status.kind, 'started'); if (status.kind === 'started') assert.equal(status.outcome, null);
  const end = AgentEvent.new(conversation, 2n, 0n, operation, {type: 'turnFinished', turnId: record.turn_id, outcome: 'completed'});
  await f.database.write(JournalCommand.new(conversation, randomUUID(), 1n, [end], null, 1790000000000n), {mode: 'immediate'});
  status = await f.database.inspectPaperStart(request); assert.equal(status.kind, 'started'); if (status.kind === 'started') assert.equal(status.outcome, 'completed');
});
test('all start observers preserve unexpected SQL-lock exceptions', async t => {
  const f = await fixture(t), original = Symbol('lock unwind'), common = {conversationId: conversation, requestId: operation, contextSnapshotId: randomUUID(), manuscriptId: manuscript, model};
  const mocked = t.mock.method(f.database.raw, 'acquire', () => {throw original;});
  try {
    await assert.rejects(f.database.inspectWritingStart({...common, compactRevision: null}), cause => cause === original);
    await assert.rejects(f.database.inspectQueueStart({...common, inputId: randomUUID(), expectedRevision: 0n, mode: 'deepSeekNonThinking'}), cause => cause === original);
    await assert.rejects(f.database.inspectPaperStart({...common, paperId: randomUUID(), paperContextSnapshotId: randomUUID(), mode: 'deepSeekNonThinking'}), cause => cause === original);
  } finally {mocked.mock.restore();}
});
