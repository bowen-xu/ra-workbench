import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {unlink} from 'node:fs/promises';
import {test} from 'node:test';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {SubmissionError, type ContextText} from '@research-assistant/agent-core/submission';
import {WorkspacePreparationFixture} from '../../../../tests/integration/data-migration-original-workspace-prepare-fixture.mts';
import sqlite3 from '@appthreat/sqlite3';
import {freezeGrantSql, grant} from '../../src/agent/host-execution.mts';
import {MutexUnwind} from '../../src/storage/synchronization.mts';
import {Waiting} from '../../../../tests/integration/data-migration-original-workspace-source.mts';
import {WorkspacePrepareIntent, WorkspacePrepareSource} from '../../src/data-interface/sql-immediate/workspace-prepare.mts';
import {WORKSPACE_PREPARE_FAMILY, identity} from '../../src/data-interface/sql-immediate/workspace-prepare/types.mts';
import {materializationError} from '../../src/data-interface/sql-immediate/workspace-prepare/mutation.mts';
import {WorkspaceContextReader, type WorkspaceContextRequest} from '../../src/agent/workspace-context.mts';
import {WorkspaceStorageError, WorkspaceSubmissionError} from '../../src/agent/workspace-submission.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import type {Connection} from '../../src/storage/connection.mts';
const operation = '10000000-0000-4000-8000-000000000001', conversation = '10000000-0000-4000-8000-000000000002', workspaceResource = '10000000-0000-4000-8000-000000000003';
const fence = {epoch: '10000000-0000-4000-8000-000000000004', position: 0n};
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
function intent(text = ' Explain🙂 ', revision: bigint | null = null): WorkspacePrepareIntent {
  return new WorkspacePrepareIntent({conversationId: conversation, requestId: operation, text, context: {resourceId: workspaceResource, files: []},
    userInput: [], resources: [], retrieval: null, model: null, sessionConfig: null, turnConfig: null}, revision);
}
function failed(cause: unknown, kind: string, reason: string): boolean {
  return cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof SqlImmediateFailure
    && cause.failure.error.kind === kind && cause.failure.error.diagnostic()?.safeCause === reason;
}
/** Mock only the selected source data; Core still owns all validation, SQL and receipts. */
class SelectedSource extends WorkspaceContextReader {
  reads = 0; forbidden = false;
  async selected(_db: Connection, _root: string, request: WorkspaceContextRequest): Promise<readonly ContextText[]> {
    this.reads++; if (this.forbidden) throw new Error('historical replay must not read a source');
    const text = 'Frozen workspace', hash = digest(text);
    return [{sourceId: 'workspace:' + digest(request.resourceId + '/main.tex'), kind: 'workspace', resourceId: 'main.tex',
      revision: 'sha256:' + hash, text, anchor: JSON.stringify({resourceId: request.resourceId, diskSha256: hash, bufferRevision: null, startUtf16: null, endUtf16: null})}];
  }
  async currentFile(): Promise<readonly ContextText[]> {throw new Error('no supplemental file selected');}
}

test('workspace intent retains original canonical Value bytes for regular and compact purpose', () => {
  for (const [text, revision] of [[' Explain🙂 ', null], ['/compact', 0n]] as const) {
    const command = intent(text, revision), purpose = revision === null ? '{"type":"regular"}' : '{"expectedRevision":0,"type":"compact"}';
    const value = `{"purpose":${purpose},"request":{"context":{"files":[],"resourceId":"${workspaceResource}"},"conversationId":"${conversation}","model":null,"requestId":"${operation}","resources":[],"retrieval":null,"sessionConfig":null,"text":${JSON.stringify(text)},"turnConfig":null,"userInput":[]},"schemaVersion":1}`;
    assert.equal(identity(command).fingerprint.toString('hex'), digest(`${WORKSPACE_PREPARE_FAMILY}:1:` + value));
  }
  assert.throws(() => identity(intent('/compact', 9007199254740992n)), cause => cause instanceof SqlImmediateFailure && cause.reason instanceof CatalogError);
  assert.throws(() => identity(intent('/compact', -1n)), cause => cause instanceof SqlImmediateFailure && cause.reason instanceof CatalogError);
});

test('storage errors retain exact SQL failure while SDK context and submission errors keep original classification', () => {
  const command = intent(), inner = new SqlImmediateFailure('Conflict', SqlImmediateDiagnostic.forOperation(operation, fence, 'original', 'synthetic'));
  assert.equal(materializationError(command, fence, new WorkspaceSubmissionError('Storage', new WorkspaceStorageError(inner))), inner);
  const context = materializationError(command, fence, new WorkspaceSubmissionError('Context', 'budget'));
  assert.equal(context.kind, 'Invalid'); assert.equal(context.diagnostic()?.safeCause, 'workspace_context_budget_exceeded');
  const input = materializationError(command, fence, new WorkspaceSubmissionError('Input', new SubmissionError('Corrupt')));
  assert.equal(input.kind, 'Corrupt'); assert.equal(input.diagnostic()?.safeCause, 'workspace_input_corrupt');
  const unknown = new Error('synthetic unexpected payload');
  assert.throws(() => materializationError(command, fence, unknown), cause => cause === unknown);
});

test('Core commits regular and compact preparation through the reader port and replays without source reads', async t => {
  for (const compact of [false, true]) {
    let f = await WorkspacePreparationFixture.create(compact); t.after(() => f.close());
    f.intent = new WorkspacePrepareIntent({...f.intent.request, retrieval: null}, f.intent.compactRevision);
    const reader = new SelectedSource(), record = await f.db.prepareWorkspaceContext(f.intent, f.source(), reader);
    assert.equal(reader.reads, 1);
    for (const table of ['agent_submissions', 'agent_turn_resource_grants', 'agent_turn_shell_grants', 'data_sql_operation_receipts']) assert.equal(await f.count(table), 1);
    assert.equal(await f.count('agent_compaction_preparations'), compact ? 1 : 0); assert.equal(await f.trace(), 'previewed');
    const status = await f.db.workspacePrepareStatus(f.intent); assert.equal(status.kind, 'committed');
    if (status.kind !== 'committed') throw new Error('committed status expected');
    const proof = status.receipt; assert.equal(proof.sqlFence.position, 0n);
    reader.forbidden = true; await unlink(f.sourceFile);
    assert.deepEqual(await f.db.prepareWorkspaceContext(f.intent, f.source(), reader), record); assert.equal(reader.reads, 1);
    assert.deepEqual(await f.prepare(), record);
    f = await f.reopen();
    const reopened = await f.db.workspacePrepareStatus(f.intent); assert.equal(reopened.kind, 'committed');
    if (reopened.kind === 'committed') {assert.deepEqual(reopened.record, record); assert.deepEqual(reopened.receipt.sqlFence, proof.sqlFence);}
    assert.deepEqual(await f.db.replayWorkspacePrepare(f.intent), record);
  }
});

test('original Waiting reader releases a context need only after original transaction rollback', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  await assert.rejects(f.db.prepareWorkspaceContext(f.intent, f.source(), new Waiting()), cause => cause instanceof Flow && cause.kind === 'need'
    && cause.need.kind === 'context' && cause.need.input.phase === 'validate');
  assert.equal(f.sql.inTransaction, false);
  assert.equal(await f.count('agent_submissions'), 0); assert.equal(await f.count('data_sql_operation_receipts'), 0);
  assert.equal(await f.trace(), 'previewed');
});

test('context budget rejection remains invalid input and leaves the owner usable without a proof', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  class Budget extends SelectedSource {override async selected(): Promise<readonly ContextText[]> {throw Flow.original('budget');}}
  await assert.rejects(f.db.prepareWorkspaceContext(f.intent, f.source(), new Budget()), cause => failed(cause, 'Invalid', 'workspace_context_budget_exceeded'));
  assert.equal(f.sql.inTransaction, false); assert.equal(await f.count('data_sql_operation_receipts'), 0);
  await f.db.withGuard(async () => {});
});

test('source and intent mismatch is refused before materialization or publication', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  const source = f.source(), reader = new SelectedSource(); source.request.text = 'changed';
  await assert.rejects(f.db.prepareWorkspaceContext(f.intent, source, reader), cause => cause instanceof Flow && cause.kind === 'fail'
    && cause.failure.error instanceof SqlImmediateFailure && cause.failure.error.kind === 'Domain'
    && cause.failure.error.reason instanceof CatalogError && cause.failure.error.reason.code === 'InvalidInput');
  assert.equal(reader.reads, 0); assert.equal(await f.count('data_sql_operation_receipts'), 0); assert.equal(f.sql.inTransaction, false);
});

test('missing selected domain source stays explicit and never fabricates preparation or consumes trace', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  const base = f.source(), missing = new WorkspacePrepareSource(f.store.withoutStaticWorkspaceContextSources(), base.request, base.model, base.confirmed);
  await assert.rejects(f.db.prepareWorkspaceSubmission(f.intent, missing), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Unavailable'
    && cause.diagnostic()?.safeCause === 'workspace_context_source_unavailable');
  assert.equal(await f.trace(), 'previewed'); assert.equal(await f.count('agent_submissions'), 0);
  assert.equal(await f.count('data_sql_operation_receipts'), 0); await f.db.withGuard(async () => {});
});

test('original host SQL grants freeze once and require a live bound target and unfinished turn', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  f.intent = new WorkspacePrepareIntent({...f.intent.request, retrieval: null}, null);
  const record = await f.db.prepareWorkspaceContext(f.intent, f.source(), new SelectedSource());
  const legacy = await sqlite3.open(':memory:');
  try {await freezeGrantSql(legacy, record); assert.equal(await grant(legacy, record), null);} finally {await legacy.close();}
  const note = '10000000-0000-4000-8000-000000000010';
  await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", note);
  await f.sql.run("update agent_conversation_bindings set resource_kind='note',resource_id=?1 where conversation_id=?2", note, record.conversation_id);
  await f.sql.run("update agent_host_shell_grants set host_kind='note',resource_id=?1 where conversation_id=?2", note, record.conversation_id);
  await freezeGrantSql(f.sql, record); assert.equal(await f.count('agent_turn_shell_grants'), 1);
  assert.equal(await grant(f.sql, record), 'synthetic-grant');
  await f.sql.run("update note_pages set status='trashed' where id=?1", note);
  assert.equal(await grant(f.sql, record), null);
  await f.sql.run("update note_pages set status='active' where id=?1", note);
  await f.sql.run("update agent_host_shell_grants set revision='new-consent' where conversation_id=?1", record.conversation_id);
  assert.equal(await grant(f.sql, record), null);
  await f.sql.run("update agent_host_shell_grants set revision='synthetic-grant' where conversation_id=?1", record.conversation_id);
  await f.sql.run("insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)",
    record.conversation_id, JSON.stringify({payload: {type: 'turnFinished', turnId: record.turn_id}}));
  assert.equal(await grant(f.sql, record), null);
});

test('workspace preparation status keeps original poison classification and makes no owner changes', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  const before = await f.db.owner!.inspect(), cause = new MutexUnwind('synthetic SQL unwind');
  await assert.rejects(f.db.raw.run(async () => {throw cause;}), error => error === cause);
  await assert.rejects(f.db.workspacePrepareStatus(f.intent), error => error instanceof SqlImmediateFailure && error.kind === 'Corrupt'
    && error.diagnostic()?.phase === 'workspace-prepare-status' && error.diagnostic()?.safeCause === 'sql_mutex_poisoned');
  assert.deepEqual(await f.db.owner!.inspect(), before); assert.equal(f.sql.inTransaction, false);
});

test('workspace replay blocks its owner when the SQL mutex poisons after admission', async t => {
  const f = await WorkspacePreparationFixture.create(false); t.after(() => f.close());
  const owner = f.db.owner!; const materialize = owner.materializeGuard.bind(owner);
  const hook = t.mock.method(owner, 'materializeGuard', async (...[action]: Parameters<typeof owner.materializeGuard>) =>
    materialize(async guard => {
      const cause = new MutexUnwind('synthetic SQL unwind');
      await assert.rejects(f.db.raw.run(async () => {throw cause;}), error => error === cause);
      return action(guard);
    }));
  try {await assert.rejects(f.db.replayWorkspacePrepare(f.intent), error => error instanceof SqlImmediateFailure && error.kind === 'Corrupt'
    && error.diagnostic()?.phase === 'workspace-prepare-replay' && error.diagnostic()?.safeCause === 'sql_mutex_poisoned');}
  finally {hook.mock.restore();}
  assert.equal((await owner.inspect()).blocked, true); assert.equal(f.sql.inTransaction, false);
  assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
});
