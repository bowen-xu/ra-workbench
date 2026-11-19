import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {QueueError} from '@research-assistant/agent-core/input-queue';
import {fixture, conversation, manuscript, input, queuePreviewIntent} from './writing-queue-entry-fixture.mts';
import {QueueEditIntent, QueueEditFailure} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {QueueStorageError} from '../../src/agent/repository/input-queue.mts';
import {AgentModelPreparationError} from '../../src/ai/agent-configuration.mts';
import {WritingQueuePreviewError} from '../../src/agent/writing-submission/queue-preview.mts';
import {WritingSubmissionService, WritingSubmissionError} from '../../src/agent/writing-submission.mts';
import * as previewPrepare from '../../src/agent/writing-submission/queue-preview/prepare.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PrepareSerde} from '../../src/agent/writing-queued-compaction.mts';
import {wireRequest} from '../../src/agent/writing-submission/prepare-owned.mts';
import type {PrepareIntent} from '../../src/agent/repository/input-queue/queued-compaction.mts';

for (const kind of ['prepare', 'release', 'admitted'] as const) test('caller editing cannot acquire the execution-only ' + kind + ' authority', async t => {
  const f = await fixture(t), command = new QueueEditIntent(conversation, randomUUID(), 0n, null, {kind: 'manuscript', manuscriptId: manuscript}, {kind, id: input});
  await assert.rejects(f.service.editInputQueueIntent(command), error => error instanceof QueueEditFailure && error.kind === 'Domain'
    && error.original instanceof QueueStorageError && error.original.kind === 'Queue' && error.original.queueError instanceof QueueError && error.original.queueError.code === 'Invalid');
  assert.equal(f.state.calls, 0);
});

test('actual service queue editing returns the original queue, binds its origin and replays', async t => {
  const f = await fixture(t), command = new QueueEditIntent(conversation, randomUUID(), 0n, null, {kind: 'manuscript', manuscriptId: manuscript}, {kind: 'add', input: {id: input, text: 'Explain', userInput: [], origin: null}});
  const queue = await f.service.editInputQueueIntent(command); assert.equal(queue.inputs()[0]?.origin?.resourceId, manuscript);
  assert.equal((await f.service.editInputQueueIntent(command)).equals(queue), true); assert.equal((await f.service.readInputQueue(manuscript, conversation)).equals(queue), true);
  await f.sql.run('delete from agent_conversation_bindings where conversation_id=?1', conversation);
  await assert.rejects(f.service.editInputQueueIntent(command), error => error instanceof QueueEditFailure && error.original instanceof QueueStorageError && error.original.kind === 'Closed');
});

test('model preparation uses all original finite safe prewrite classifications', () => {
  for (const [kind, cause] of [['Settings','model_settings_unavailable'],['Disabled','model_provider_disabled'],['Credentials','model_credentials_unavailable'],['ChatGptTransportUnavailable','chatgpt_transport_unavailable'],['UnsupportedProtocol','model_protocol_unsupported'],['Worker','model_preparation_worker_unavailable'],['Transport','model_transport_unavailable']] as const) {
    const error = previewPrepare.modelSelectionFailure(input, new AgentModelPreparationError(kind)); assert.equal(error.kind, 'Unavailable'); assert.equal(error.diagnostic()?.safeCause, cause); assert.equal(error.diagnostic()?.epoch, null); assert.equal(error.diagnostic()?.phase, 'queue-prepare-model-selection');
  }
  const unknown = new Error('unexpected model failure'); assert.throws(() => previewPrepare.modelSelectionFailure(input, unknown), error => error === unknown);
});

test('actual preview prepares, replays before model/source changes and cancels through the same service', async t => {
  const f = await fixture(t); await f.add(); const request = f.request(), command = queuePreviewIntent(request, input, 1n);
  const prepared = await f.service.prepareQueuePreview(f.models, command, request); assert.equal(prepared.queue.preparing(), input); assert.equal(f.state.calls, 1);
  f.state.failure = new AgentModelPreparationError('Credentials'); f.binding.error = new Error('replay must not read sources');
  assert.deepEqual((await f.service.prepareQueuePreview(f.models, command, request)).record, prepared.record); assert.equal(f.state.calls, 1);
  const cancelled = await f.service.cancelQueuePreview(manuscript, conversation, randomUUID(), prepared.queue.revision(), input, request.requestId); assert.equal(cancelled.preparing(), null);
});

test('known model failure is prewrite and leaves real queue and receipts unchanged', async t => {
  const f = await fixture(t), queue = await f.add(), request = f.request(), command = queuePreviewIntent(request, input, 1n); f.state.failure = new AgentModelPreparationError('Credentials');
  await assert.rejects(f.service.prepareQueuePreview(f.models, command, request), error => error instanceof WritingQueuePreviewError && error.kind === 'Storage' && error.original instanceof SqlImmediateFailure && error.original.diagnostic()?.safeCause === 'model_credentials_unavailable');
  assert.equal((await f.service.readQueuePreviewPrepareStatus(command)).kind, 'notFound'); assert.equal((await f.service.readInputQueue(manuscript, conversation)).equals(queue), true);
});

test('selected preview source errors keep their original Writing variant and unknown errors retain identity', async t => {
  const f = await fixture(t); await f.add(); const request = f.request(), command = queuePreviewIntent(request, input, 1n), original = new WritingSubmissionError('Unavailable'); f.binding.error = original;
  await assert.rejects(f.service.prepareQueuePreview(f.models, command, request), error => error instanceof WritingQueuePreviewError && error.kind === 'Writing' && error.original === original);
  const unexpected = new Error('unexpected source'); f.binding.error = unexpected;
  await assert.rejects(f.service.prepareQueuePreview(f.models, command, request), error => error === unexpected);
});

async function compactCommand(f: Awaited<ReturnType<typeof fixture>>, text = '/compact') {
  const request = f.request(text), requestJson = decodeJsonValue(PrepareSerde.encode({inputId: input, expectedQueueRevision: 1n, previousRequestId: null, expectedRevision: 0n, submission: wireRequest(request)}));
  const command: PrepareIntent = {conversationId: conversation, manuscriptId: manuscript, inputId: input, requestId: request.requestId, expectedQueueRevision: 1n, expectedRevision: 0n, previousRequestId: null, requestJson}; return {request, command};
}

test('queued compact prepares and restores its original proof before later model/source failure', async t => {
  const f = await fixture(t); await f.add('/compact'); const {request, command} = await compactCommand(f);
  const saved = await f.service.prepareQueuedCompaction(f.models, command, request); assert.equal(saved.queue.preparing(), input); assert.equal(f.state.calls, 1);
  f.state.failure = new AgentModelPreparationError('Settings'); f.binding.error = new Error('no source replay');
  assert.deepEqual((await f.service.prepareQueuedCompaction(f.models, command, request)).record, saved.record); assert.equal(f.state.calls, 1);
});

test('compact command follows Rust whitespace rather than the JavaScript BOM rule', async t => {
  const f = await fixture(t), {request, command} = await compactCommand(f, '\ufeff/compact');
  await assert.rejects(f.service.prepareQueuedCompaction(f.models, command, request), error => error instanceof Error && 'kind' in error && error.kind === 'Invalid'); assert.equal(f.state.calls, 0);
});

test('queue edit and preview input are frozen before the real SQL lock wait', async t => {
  const f = await fixture(t), item = {id: input, text: 'Explain', userInput: [], origin: null}, command = new QueueEditIntent(conversation, randomUUID(), 0n, null, {kind: 'manuscript', manuscriptId: manuscript}, {kind: 'add', input: item});
  const lease = await f.database.raw.acquire(), editing = f.service.editInputQueueIntent(command); item.text = 'changed after invocation'; lease.release();
  const saved = await editing; assert.equal(saved.inputs()[0]?.text, 'Explain');
  const request = f.request(), preview = queuePreviewIntent(request, input, 1n); let entered!: () => void, release!: () => void; const start = new Promise<void>(resolve => {entered = resolve;}), proceed = new Promise<void>(resolve => {release = resolve;});
  f.state.beforeReturn = async () => {entered(); await proceed;}; const preparing = f.service.prepareQueuePreview(f.models, preview, request); await start; request.text = 'changed while model awaited'; release();
  assert.equal((await preparing).record.input.text, 'Explain');
});

test('the real queue worker retains its I/O owner until SQL settles and then releases its temporary handles', async t => {
  const f = await fixture(t); let disposed = false;
  const owner = new WorkerRetention({async [Symbol.asyncDispose]() {disposed = true;}}), service = new WritingSubmissionService(f.store, null, owner, null);
  t.after(() => owner[Symbol.asyncDispose]());
  const command = new QueueEditIntent(conversation, randomUUID(), 0n, null, {kind: 'manuscript', manuscriptId: manuscript}, {kind: 'pause'});
  const lease = await f.database.raw.acquire(), editing = service.editInputQueueIntent(command);
  await owner[Symbol.asyncDispose](); assert.equal(disposed, false); lease.release(); await editing; assert.equal(disposed, true);
});

test('compact accepts original NEL whitespace and passes the original selection to model preparation', async t => {
  const f = await fixture(t), text = '\u0085/compact\u0085'; await f.add(text); const {request, command} = await compactCommand(f, text);
  request.model = {providerId: 'synthetic-selection', modelId: 'synthetic-id', reasoningEffort: null, serviceTier: null};
  const original = structuredClone(request.model), saved = await f.service.prepareQueuedCompaction(f.models, command, request);
  assert.equal(saved.queue.preparing(), input); assert.deepEqual(f.state.selections, [original]); assert.deepEqual(request.model, original);
});

test('compact source exceptions keep unexpected identity rather than invoking typed source conversion', async t => {
  const f = await fixture(t); await f.add('/compact'); const {request, command} = await compactCommand(f), failure = new Error('unexpected compact source'); f.binding.error = failure;
  await assert.rejects(f.service.prepareQueuedCompaction(f.models, command, request), error => error === failure);
});
