import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {SubmissionError, type SubmissionInput} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SqliteSubmissionStore, insertIn} from '../../src/agent/repository/submissions.mts';
import {WritingSubmissionService} from '../../src/agent/writing-submission.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {readStatus, QueuedStartStatusResponseSerde} from '../../src/agent/writing-start/queued-status.mts';
import type {QueuedStartRequest} from '../../src/agent/writing-start.mts';
import {ResponseSerde as PaperStatusSerde} from '../../src/agent/reading-start/status.mts';
import {ShellTools, EXEC, PROCESS} from '../../src/agent/shell-tools.mts';
import {RunError} from '@research-assistant/agent-core/runner';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {fixture} from './context-prepare-replay-fixture.mts';

test('latest submission preserves original NotFound and Corrupt failures around actual SQL records', async t => {
  const db = await migratedConnection(t), repository = new SqliteSubmissionStore(db), conversation = randomUUID();
  await assert.rejects(repository.latestForConversation(conversation), cause => cause instanceof SubmissionError && cause.code === 'NotFound');
  await db.run("insert into agent_conversations(id,title) values(?1,'Latest submission fixture')", [conversation]);
  const input: SubmissionInput = {text: 'Synthetic input', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'fixture', revision: null}, reasoningEffort: null, serviceTier: null, remoteCompactionV2: null, context: [], instructions: [], instructionConfigs: [], skills: []};
  const first = await insertIn(db, conversation, randomUUID(), input);
  assert.deepEqual(await repository.latestForConversation(conversation), first);
  const second = await insertIn(db, conversation, randomUUID(), {...input, text: 'Later synthetic input'});
  assert.deepEqual(await repository.latestForConversation(conversation), second);
  await db.run("update agent_submissions set input_json='{}' where request_id=?1", [second.request_id]);
  await assert.rejects(repository.latestForConversation(conversation), cause => cause instanceof SubmissionError && cause.code === 'Corrupt');
});

test('unavailable queue worker returns serializable unconfirmed status with original operation identity', async t => {
  const f = await fixture(t), retained = new WorkerRetention();
  await retained[Symbol.asyncDispose]();
  const service = new WritingSubmissionService(f.store, null, retained);
  const request: QueuedStartRequest = {inputId: randomUUID(), expectedRevision: 0n, start: {conversationId: randomUUID(), requestId: randomUUID(), manuscriptId: randomUUID(), contextSnapshotId: randomUUID(), model: {providerId: 'fixture', modelId: 'fixture', revision: null}, mode: 'deepSeekNonThinking'}};
  const response = await readStatus(service, request);
  assert.equal(response.status.type, 'unconfirmed');
  if (response.status.type !== 'unconfirmed') assert.fail('expected unconfirmed worker observation');
  const diagnostic = response.status.detail;
  assert.equal(diagnostic.operationId, request.start.requestId);
  assert.equal(diagnostic.safeCause, 'queue_start_inspection_worker_unavailable');
  const wire = decodeJsonValue(QueuedStartStatusResponseSerde.encode(response));
  assert.ok(isJsonObject(wire) && isJsonObject(wire.status));
  assert.deepEqual(wire.status.detail, diagnostic.toJSON());
  const paper = decodeJsonValue(PaperStatusSerde.encode({schemaVersion: 1, intent: {conversationId: request.start.conversationId, requestId: request.start.requestId, paperId: 'synthetic-paper', paperContextSnapshotId: 'synthetic-paper-context', contextSnapshotId: request.start.contextSnapshotId, model: request.start.model, mode: request.start.mode}, status: {type: 'unconfirmed', detail: diagnostic}}));
  assert.ok(isJsonObject(paper) && isJsonObject(paper.status));
  assert.deepEqual(paper.status.detail, diagnostic.toJSON());
});

test('shell request variants retain command, process, text and yield bounds before process launch', () => {
  const parse = (name: string, args: Parameters<typeof ShellTools.parse>[0]['arguments']) => ShellTools.parse({namespace: null, rawArgumentsJson: null, callId: 'synthetic-call', name, arguments: args});
  assert.equal(parse(EXEC, {command: 'printf synthetic', yield_ms: 60000n}).kind, 'exec');
  for (const args of [{command: ''}, {command: 'bad\0command'}, {command: 'x', yield_ms: 60001n}]) assert.throws(() => parse(EXEC, args), cause => cause instanceof RunError && cause.code === 'ToolArguments');
  for (const args of [{action: 'poll', process_id: randomUUID(), yield_ms: 60000n}, {action: 'write', process_id: randomUUID(), text: ''}, {action: 'close_input', process_id: randomUUID()}, {action: 'cancel', process_id: randomUUID()}]) assert.equal(parse(PROCESS, args).kind, 'process');
  assert.throws(() => parse(PROCESS, {action: 'poll', process_id: randomUUID(), yield_ms: 60001n}), cause => cause instanceof RunError && cause.code === 'ToolArguments');
  assert.throws(() => parse(PROCESS, {action: 'write', process_id: randomUUID(), text: 'x'.repeat(65537)}), cause => cause instanceof RunError && cause.code === 'ToolArguments');
});
