import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import type {UserInput} from '@research-assistant/agent-api';
import type {QueueEdit} from '@research-assistant/agent-core/input-queue';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {QueueEditIntent, wireEdit, type QueueEditScope} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';

const conversation = '11111111-1111-4111-8111-111111111111';
const request = '22222222-2222-4222-8222-222222222222';
const inputId = '33333333-3333-4333-8333-333333333333';
function inputs(revision = 'local-only-1'): readonly UserInput[] {
  return [
    {type: 'text', text: 'draft', textElements: []},
    {type: 'mention', name: 'input.tex', target: {
      kind: 'file', sourceId: 'source-root', resourceId: 'file-resource', sourceUrl: null, revision,
    }},
  ];
}
const add = (revision = 'local-only-1'): QueueEdit => ({
  kind: 'add', input: {id: inputId, text: 'draft', userInput: inputs(revision), origin: null},
});
// Original json! produces sorted Value maps; MentionTarget::File skips revision
// and absent source_url. These literals describe that original wire, not JS object order.
const inputWire = '[{"text":"draft","textElements":[],"type":"text"},{"name":"input.tex","target":{"kind":"file","resourceId":"file-resource","sourceId":"source-root"},"type":"mention"}]';
const addWire = `{"inputId":"${inputId}","text":"draft","type":"add","userInput":${inputWire}}`;

for (const [name, edit, expected] of [
  ['add', add(), addWire],
  ['restore', {kind: 'restore', input: {id: inputId, text: 'draft', userInput: inputs(), origin: null}, sourceId: request, index: 4n, paused: true},
    `{"index":4,"inputId":"${inputId}","sourceInputId":"${request}","text":"draft","type":"restore","userInput":${inputWire}}`],
  ['update', {kind: 'update', id: inputId, text: 'draft', userInput: inputs()},
    `{"inputId":"${inputId}","text":"draft","type":"update","userInput":${inputWire}}`],
] satisfies readonly (readonly [string, QueueEdit, string])[]) {
  test(`queue ${name} retains the original structured input wire`, () => {
    const value = wireEdit(edit);
    assert.ok(value !== undefined);
    assert.equal(new TextDecoder().decode(encodeJsonValue(value)), expected);
  });
}

test('queue fingerprint retains original struct field order and nested Value ordering', () => {
  const intent = new QueueEditIntent(conversation, request, 7n, null, {kind: 'context'}, add());
  const original = `["agent.input_queue.edit",1,{"conversationId":"${conversation}","requestId":"${request}","expectedRevision":7,"scope":{"kind":"context"},"edit":${addWire}}]`;
  assert.deepEqual(intent.identity().fingerprint, createHash('sha256').update(original).digest());
});

test('local mention revision does not become a persisted queue fingerprint field', () => {
  const first = new QueueEditIntent(conversation, request, 7n, null, {kind: 'context'}, add('local-only-1'));
  const second = new QueueEditIntent(conversation, request, 7n, null, {kind: 'context'}, add('local-only-2'));
  assert.deepEqual(first.identity().fingerprint, second.identity().fingerprint);
});

test('structured input encoding failures retain operation identity and the existing diagnostic', () => {
  const intent = new QueueEditIntent(conversation, request, 7n, null, {kind: 'context'}, {
    kind: 'update', id: inputId, text: 'draft',
    userInput: [{type: 'text', text: 'draft', textElements: [{startUtf16: -1n, endUtf16: 1n, itemIndex: 1n}]}],
  });
  assert.throws(() => intent.identity(), (cause: unknown) => {
    assert.ok(cause instanceof SqlImmediateFailure);
    assert.equal(cause.kind, 'Invalid');
    assert.equal(cause.diagnostic()?.operationId, request);
    assert.equal(cause.diagnostic()?.safeCause, 'queue_edit_encoding_failed');
    return true;
  });
});

test('queue add lowering replaces caller origin with the original scope owner', () => {
  const scopes: QueueEditScope[] = [{kind: 'context'}, {kind: 'manuscript', manuscriptId: request},
    {kind: 'paper', paperId: 'paper'}, {kind: 'note', resourceId: request}, {kind: 'readingNote', resourceId: request}];
  for (const scope of scopes) {
    const edit = add();
    assert.equal(edit.kind, 'add');
    if (edit.kind !== 'add') throw new Error('fixture must be an add');
    const forged: QueueEdit = {...edit, input: {...edit.input, origin: {kind: 'paper', resourceId: 'forged'}}};
    const lowered = new QueueEditIntent(conversation, request, 7n, null, scope, forged).lowered();
    assert.equal(lowered.kind, 'add');
    if (lowered.kind !== 'add') throw new Error('lowered edit must remain an add');
    const expected = scope.kind === 'context' ? null : {kind: scope.kind,
      resourceId: scope.kind === 'manuscript' ? scope.manuscriptId : scope.kind === 'paper' ? scope.paperId : scope.resourceId};
    assert.deepEqual(lowered.input.origin, expected);
    assert.deepEqual(forged.input.origin, {kind: 'paper', resourceId: 'forged'});
  }
});
