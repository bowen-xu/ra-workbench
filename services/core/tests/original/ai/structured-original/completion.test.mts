/** Entire structured_generation/completion_tests.rs original receipt cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {WriteDraft} from '../../../../src/structured-resources/index.mts';
import * as resources from '../../../../src/structured-resources/index.mts';
import {StructuredGenerationFacts} from '../../../../src/ai/structured-generation-support.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {write} from '../../hbs-storage/test-sources.mts';
import {database, array, object, json} from './fixture.mts';

async function receipt(store: AppStore, resource: string, template: string | null, conversation: string, request: string) {
  await using db = await store.connection(); return new StructuredGenerationFacts(db.raw, store).completionReceipt(resource, template, conversation, request);
}
test('generation_completion_requires_the_exact_submission_resource_receipt', async () => {
  const {db, conversation} = await database(), target = await resources.findByPaper(db, 'paper', 'structuredReading'), request = randomUUID();
  const content = {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'generic_overview_v1', fields: [
    {field: 'research_question', status: 'filled', statements: [{id: 'question-1', text: '待核实的问题。', epistemicRole: 'uncertain', evidenceItemIds: []}]},
    ...['approach', 'key_result', 'conclusion', 'limitation', 'open_question'].map(field => ({field, status: 'not_found', statements: []}))]};
  const saved = await write(db, {resourceId: target.id, expectedRevision: 0n, content: json(content), requestId: 'write-operation', conversationId: conversation,
    expectedDraftRevision: null, sourceSnapshotId: null, submissionId: request, editorKind: 'agent'}); assert.equal(saved.status, 'applied');
  const root = await mkdtemp(join(tmpdir(), 'generation-completion-original-')); try {
    const store = await AppStore.forTest(db, join(root, 'objects'));
    await assert.rejects(receipt(store, target.id, null, conversation, randomUUID())); await assert.rejects(receipt(store, target.id, null, randomUUID(), request));
    const [response] = await receipt(store, target.id, null, conversation, request); assert.deepEqual(response, content);
    {await using guard = await store.connection();
      const result = await write(guard.raw, {resourceId: target.id, expectedRevision: saved.resource.revision, content: '{invalid follow-up', requestId: 'later-invalid',
        conversationId: conversation, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: request, editorKind: 'agent'});
      assert.equal(result.status, 'invalid');
    }
    await assert.rejects(receipt(store, target.id, null, conversation, request), 'an earlier successful write does not hide a later invalid draft');
  } finally {await db.close(); await rm(root, {recursive: true, force: true});}
});
test('portrait_receipt_observes_current_saved_template_and_rejects_its_failed_draft', async () => {
  const {db, conversation} = await database(), request = randomUUID(), target = await resources.findByPaper(db, 'paper', 'portrait'), template = await resources.findByPaper(db, 'paper', 'readingTemplate');
  const fields = [{id: 'question', title: '问题', question: '回应什么问题？', claimIds: []}];
  const portrait = {kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: '仅提供的摘录。', claims: ['genre', 'mode', 'paradigm'].map(dimension => ({id: dimension,
    dimension, label: '不确定', description: '证据不足。', certainty: 'uncertain', evidence: []})), template: fields};
  const input = (id: string, body: JsonValue, operation: string): WriteDraft => ({resourceId: id, expectedRevision: 0n, content: json(body), requestId: operation,
    conversationId: conversation, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: request, editorKind: 'agent'});
  assert.equal((await write(db, input(target.id, portrait, 'portrait'))).status, 'applied');
  const wrong = {kind: 'reading_template_v1', schemaVersion: 1n, name: '本文模板', fields: [{id: 'result', title: '结果', question: '得出了什么结果？'}]};
  assert.equal((await write(db, input(template.id, wrong, 'wrong-proposal'))).status, 'applied');
  const root = await mkdtemp(join(tmpdir(), 'portrait-completion-original-')); try {
    const store = await AppStore.forTest(db, join(root, 'objects')), [, observed] = await receipt(store, target.id, template.id, conversation, request);
    assert.ok(typeof observed === 'object' && observed !== null && 'required' in observed && observed.required.content !== null, 'saved template observation');
    assert.equal(object(array(object(observed.required.content).fields)[0]).id, 'result');
    {await using guard = await store.connection();
      const correct = {kind: 'reading_template_v1', schemaVersion: 1n, name: '本文模板', fields: [{id: 'question', title: '问题', question: '回应什么问题？'}]};
      const correction = {...input(template.id, correct, 'correct-template'), expectedRevision: 1n}; assert.equal((await write(guard.raw, correction)).status, 'applied');
    }
    await receipt(store, target.id, template.id, conversation, request);
    {await using guard = await store.connection();
      const invalid = {...input(template.id, {}, 'invalid-proposal'), content: '{invalid', expectedRevision: 2n}; assert.equal((await write(guard.raw, invalid)).status, 'invalid');
    }
    await assert.rejects(receipt(store, target.id, template.id, conversation, request), 'a previous valid proposal cannot hide the current invalid draft');
  } finally {await db.close(); await rm(root, {recursive: true, force: true});}
});
