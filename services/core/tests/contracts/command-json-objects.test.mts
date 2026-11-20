import assert from 'node:assert/strict';
import {test} from 'node:test';
import {InputQueue} from '@research-assistant/agent-core/input-queue';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {state, queueStateWire} from '../../src/agent/queue-contract.mts';
import {ResponseSerde as NoteQueueSerde} from '../../src/agent/note-queue.mts';
import {ResponseSerde as PaperQueueSerde} from '../../src/agent/paper-queue.mts';
import {QueueResponseSerde as WritingQueueSerde} from '../../src/agent/writing-queue.mts';
import {CreationFailure, CreationIntent} from '../../src/agent/child-creation.mts';
import {ArchiveFailure} from '../../src/agent/child-archive.mts';
import {SubmissionFailure} from '../../src/agent/child-submission.mts';
import {TrackingFailure} from '../../src/agent/child-runtime.mts';
import {CatalogCommandError} from '../../src/agent/catalog-commands.mts';
import {CatalogMutationCommandError} from '../../src/agent/catalog-commands/mutation.mts';
import {Error as NoteChildError, ErrorSerde as NoteChildErrorSerde} from '../../src/agent/note-child-commands.mts';
import {Error as ReadingChildError, ErrorSerde as ReadingChildErrorSerde} from '../../src/agent/reading-child-commands.mts';
import {DiscardConfirmation, RecoverySerde} from '../../src/agent/writing-discard-commands.mts';
import {Confirmation, Scope} from '../../src/agent/writing-workspace-commands.mts';

const conversation = '00000000-0000-0000-0000-000000000001';
const request = '00000000-0000-0000-0000-000000000002';
const turn = '00000000-0000-0000-0000-000000000003';
const context = '00000000-0000-0000-0000-000000000004';
const operation = '00000000-0000-0000-0000-000000000005';
const input = '00000000-0000-0000-0000-000000000006';

test('all queue host responses retain the original flat wire, optional fields and input order', () => {
  const queue = state(new InputQueue(conversation)
    .apply(0n, {kind: 'add', input: {id: input, text: 'Synthetic 中文 text', userInput: [], origin: null}})
    .apply(1n, {kind: 'add', input: {id: request, text: 'frozen', userInput: [{type: 'text', text: 'frozen', textElements: []}], origin: {kind: 'note', resourceId: conversation}}})
    .apply(2n, {kind: 'pauseInput', id: request}));
  const expected = {
    schemaVersion: 1n, conversationId: conversation, revision: 3n, paused: false, preparingInputId: null,
    inputs: [{inputId: input, text: 'Synthetic 中文 text'}, {inputId: request, paused: true, text: 'frozen',
      userInput: [{type: 'text', text: 'frozen', textElements: []}], origin: {kind: 'note', resourceId: conversation}}],
  };
  assert.deepEqual(queueStateWire(queue), expected);
  const before = structuredClone(queue), scope = {kind: 'readingNote', resourceId: conversation} as const;
  assert.deepEqual(decodeJsonValue(NoteQueueSerde.encode({scope, queue})), {scope, ...expected});
  assert.deepEqual(decodeJsonValue(PaperQueueSerde.encode({paperId: 'raw paper ID', queue})), {paperId: 'raw paper ID', ...expected});
  assert.deepEqual(decodeJsonValue(WritingQueueSerde.encode({manuscriptId: conversation, queue})), {manuscriptId: conversation, ...expected});
  assert.deepEqual(queue, before);
});

test('child failures retain their original nested reasons and flattened public identities', () => {
  const reason = new CatalogMutationCommandError('Domain', new CatalogCommandError('Conflict'));
  const creation = new CreationFailure(new CreationIntent(operation, conversation, {kind: 'paper', resourceId: 'raw 中文 paper'}), reason);
  const archived = new ArchiveFailure(request, {operationId: operation, id: conversation, archived: true, expectedWatermark: 9007199254740993n}, reason);
  const submission = new SubmissionFailure(conversation, request, operation, reason);
  const creationWire = {creation: {operationId: operation, id: conversation, binding: {kind: 'paper', resourceId: 'raw 中文 paper'}}, reason: 'conflict'};
  const archiveWire = {requestId: request, archive: {operationId: operation, id: conversation, archived: true, expectedWatermark: 9007199254740993n}, reason: 'conflict'};
  assert.deepEqual(creation.toJSON(), creationWire);
  assert.deepEqual(archived.toJSON(), archiveWire);
  assert.deepEqual(new ArchiveFailure(request, null, reason).toJSON(), {requestId: request, archive: null, reason: 'conflict'});
  assert.deepEqual(submission.toJSON(), {childId: conversation, requestId: request, operationId: operation, reason: 'conflict'});
  assert.deepEqual(decodeJsonValue(NoteChildErrorSerde.encode(new NoteChildError('CatalogMutation', creation))), {code: 'catalogMutation', ...creationWire});
  assert.deepEqual(decodeJsonValue(ReadingChildErrorSerde.encode(new ReadingChildError('ArchiveMutation', archived))), {code: 'archiveMutation', ...archiveWire});
  assert.deepEqual(decodeJsonValue(NoteChildErrorSerde.encode(new NoteChildError('ChildSubmissionUnconfirmed', submission))), {
    code: 'childSubmissionUnconfirmed', childId: conversation, requestId: request, operationId: operation, reason: 'conflict',
  });
});

test('both child hosts flatten the same validated tracking identities and reject malformed UUIDs', () => {
  const tracking = new TrackingFailure(conversation, request, turn, context);
  const expected = {code: 'childTrackingUnconfirmed', childConversationId: conversation, requestId: request, turnId: turn, contextSnapshotId: context};
  assert.deepEqual(decodeJsonValue(NoteChildErrorSerde.encode(new NoteChildError('ChildTrackingUnconfirmed', tracking))), expected);
  assert.deepEqual(decodeJsonValue(ReadingChildErrorSerde.encode(new ReadingChildError('ChildTrackingUnconfirmed', tracking))), expected);
  assert.throws(() => new TrackingFailure(conversation, 'malformed', turn, context).toJSON());
});

test('discard recovery preserves flat confirmation fields, exact schema and pending/complete states', () => {
  const scope = new Scope(conversation, request, conversation, context);
  const confirmation = new DiscardConfirmation(operation, new Confirmation(scope, turn, input, 'a'.repeat(64)), 'synthetic', 'b'.repeat(64));
  for (const status of ['pending', 'complete'] as const) {
    const wire = decodeJsonValue(RecoverySerde.encode({schemaVersion: 1, confirmation, state: status}));
    assert.deepEqual(wire, {schemaVersion: 1, operationId: operation, binding: {
      scope: {conversationId: conversation, requestId: request, manuscriptId: conversation, contextSnapshotId: context},
      turnId: turn, leaseId: input, manifestHash: 'a'.repeat(64),
    }, environmentId: 'synthetic', inventoryHash: 'b'.repeat(64), state: status});
  }
});
