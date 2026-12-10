import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {InputQueue} from '@research-assistant/agent-core/input-queue';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';

const execute = promisify(execFile);
for (const entry of ['workspace-submission-commands.mts', 'workspace-queue.mts', 'workspace-queue-preview.mts',
  'workspace-queue-preview/prepare.mts', 'workspace-queued-compaction.mts', 'workspace-queue-admissions.mts', 'compaction-commands/preparation.mts']) {
  test('writing command loads in a fresh ESM graph: ' + entry, async () => {
    const url = new URL('../../src/agent/' + entry, import.meta.url).href;
    const {stdout} = await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e',
      `const entry = await import(${JSON.stringify(url)}); if (Object.keys(entry).length === 0) throw new Error('empty module'); console.log('loaded');`]);
    assert.equal(stdout.trim(), 'loaded');
  });
}

const conversation = '10000000-0000-4000-8000-000000000001', requestId = '10000000-0000-4000-8000-000000000002';
const workspaceResource = '10000000-0000-4000-8000-000000000003', inputId = '10000000-0000-4000-8000-000000000004';
function wireRequest() {
  return {conversationId: conversation, requestId, text: '/compact', userInput: [], context: {manuscriptId: workspaceResource, files: []},
    resources: [], retrieval: {traceId: 'synthetic-trace', query: '文献🙂'},
    model: {providerId: 'deepseek', modelId: 'synthetic', reasoningEffort: null, serviceTier: null}, sessionConfig: null, turnConfig: null};
}

test('deferred request shapes retain exact nested codecs, required fields, u64 and unknown-field rejection', async () => {
  const commands = await import('../../src/agent/workspace-submission-commands.mts');
  const queued = await import('../../src/agent/workspace-queued-compaction.mts');
  const preview = await import('../../src/agent/workspace-queue-preview/prepare.mts');
  const compact = await import('../../src/agent/compaction-commands/preparation.mts');
  const original = wireRequest(), request = commands.PrepareRequestSerde.decode(encodeJsonValue(original));
  assert.equal(request.model?.model_id, 'synthetic'); assert.equal(request.retrieval?.validate(), undefined);
  const previewWire = {inputId, expectedRevision: 9007199254740991n, submission: original};
  const parsed = preview.QueuePreviewRequestSerde.decode(encodeJsonValue(previewWire));
  assert.deepEqual(preview.QueuePreviewRequestSerde.encode(parsed), encodeJsonValue(previewWire));
  assert.deepEqual(commands.PrepareRequestSerde.encode(parsed.submission), commands.PrepareRequestSerde.encode(request));
  const queuedWire = {inputId, expectedQueueRevision: 0n, previousRequestId: null, submission: original, expectedRevision: 0n};
  assert.deepEqual(queued.PrepareSerde.encode(queued.PrepareSerde.decode(encodeJsonValue(queuedWire))), encodeJsonValue(queuedWire));
  const compactWire = {request: original, expectedRevision: 0n};
  assert.deepEqual(compact.PrepareSerde.encode(compact.PrepareSerde.decode(encodeJsonValue(compactWire))), encodeJsonValue(compactWire));
  assert.throws(() => preview.QueuePreviewRequestSerde.decode(encodeJsonValue({...previewWire, submission: {...original, extra: true}})), SerdeError);
  assert.throws(() => preview.QueuePreviewRequestSerde.decode(encodeJsonValue({...previewWire, expectedRevision: -1n})), SerdeError);
  const {previousRequestId: _previous, ...missing} = queuedWire;
  assert.throws(() => queued.PrepareSerde.decode(encodeJsonValue(missing)), SerdeError);
});

test('deferred response shapes preserve original shared previews, queues and optional retirement', async () => {
  const commands = await import('../../src/agent/workspace-submission-commands.mts');
  const queued = await import('../../src/agent/workspace-queued-compaction.mts');
  const previews = await import('../../src/agent/workspace-queue-preview.mts');
  const queueCommands = await import('../../src/agent/workspace-queue.mts');
  const admissions = await import('../../src/agent/workspace-queue-admissions.mts');
  const compact = await import('../../src/agent/compaction-commands/preparation.mts');
  const record: SubmissionRecord = {conversation_id: conversation, request_id: requestId, turn_id: inputId, context_snapshot_id: workspaceResource,
    input: {text: '/compact', model: {providerId: 'fixture', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null,
      remoteCompactionV2: null, userInput: [], skillInstructions: [], context: [], instructions: [], instructionConfigs: [], skills: []}};
  const preview = commands.SubmissionPreview.fromRecord(record, workspaceResource), queue = queueCommands.response(InputQueue.new(conversation), workspaceResource);
  const previewValue = decodeJsonValue(commands.SubmissionPreviewSerde.encode(preview)), queueValue = decodeJsonValue(queueCommands.QueueResponseSerde.encode(queue));
  assert.deepEqual(decodeJsonValue(previews.QueuePreviewResponseSerde.encode({schemaVersion: 1, inputId, preview, queue})),
    {schemaVersion: 1n, inputId, preview: previewValue, queue: queueValue});
  assert.deepEqual(decodeJsonValue(admissions.ItemSerde.encode({inputId, expectedRevision: 0n, preview})), {inputId, expectedRevision: 0n, preview: previewValue});
  assert.deepEqual(decodeJsonValue(compact.PreviewSerde.encode(new compact.Preview(preview, 0n))), {preview: previewValue, expectedRevision: 0n});
  const retirement = new previews.CancelStatusResponse({conversationId: conversation, manuscriptId: workspaceResource, requestId,
    expectedRevision: 0n, inputId, previewRequestId: requestId}, {type: 'notFound'});
  const base = {schemaVersion: 1, kind: 'compact' as const, inputId, requestId, claimRevision: 0n, expectedRevision: 0n, preview, queue, outcome: null, current: false};
  assert.deepEqual(decodeJsonValue(queued.PreviewSerde.encode({...base, retirement})), {schemaVersion: 1n, kind: 'compact', inputId, requestId,
    claimRevision: 0n, expectedRevision: 0n, preview: previewValue, queue: queueValue, outcome: null, current: false,
    retirement: decodeJsonValue(previews.CancelStatusResponseSerde.encode(retirement))});
  const omitted = decodeJsonValue(queued.PreviewSerde.encode({...base, retirement: null}));
  assert.ok(isJsonObject(omitted)); assert.equal(Object.hasOwn(omitted, 'retirement'), false);
});
