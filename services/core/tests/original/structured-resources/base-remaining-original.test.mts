/** Original structured_resources/tests.rs five complete case bodies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {parse as parseUuid} from '../../../src/runtime/uuid.mts';
import {database, paper, reading, template, draft, structured as s, hbsSources as h, sql, json} from './remaining-original-fixture.mts';
test('invalid_raw_content_is_durable_idempotent_and_patchable_before_template_approval', async t => {
  const db = await database(t), target = await s.createTemplate(db, '测试模板', 'create', 'test-conversation');
  const input = draft(target.id, '{invalid', 'write-invalid'), result = await h.write(db, structuredClone(input));
  assert.equal(result.status, 'invalid'); assert.equal((await s.get(db, target.id)).revision, 0n);
  assert.equal((await h.write(db, input)).draft!.revision, 1n);
  assert.equal((await s.readText(db, target.id, 'test-conversation', false)).text, '{invalid');
  const pending = await h.patch(db, {resourceId: target.id, draftId: result.draft!.id, expectedRevision: 0n, expectedDraftRevision: 1n, requestId: 'patch', edits: [{oldText: '{invalid', newText: template()}], conversationId: 'test-conversation', submissionId: 'submission'});
  assert.equal(pending.status, 'applied'); assert.equal(pending.draft, null); assert.ok(pending.resource.pendingFieldIds.length > 0);
  assert.equal((await s.get(db, target.id)).revision, 1n); assert.equal((await s.readText(db, target.id, 'test-conversation', false)).draft, null);
});
test('paper_creation_preallocates_stable_uuid_resources_without_empty_formal_payloads', async t => {
  const db = await database(t); await db.run(sql('base', 1), []); const before = await s.ensurePaperResources(db, 'paper'); assert.equal(before.length, 3);
  for (const resource of before) {parseUuid(resource.id); assert.equal(resource.revision, 0n); assert.equal(resource.content, null); assert.equal((await s.readText(db, resource.id, null, false)).text, ''); assert.equal(resource.sourceUri, `source://library/paper/${resource.id}`);}
  assert.deepEqual((await s.ensurePaperResources(db, 'paper')).map(v => v.id), before.map(v => v.id));
});
test('portrait_coverage_type_error_preserves_the_draft_with_an_exact_path', async t => {
  const db = await database(t); await paper(db); const target = await s.findByPaper(db, 'paper', 'portrait');
  const raw = json({kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: {pages: [1n]}, claims: [], template: []});
  const result = await h.write(db, draft(target.id, raw, 'bad-coverage'));
  assert.equal(result.status, 'invalid'); assert.equal(result.errors[0]!.path, '$.coverage'); assert.equal(result.errors[0]!.code, 'invalid_type');
  assert.equal((await s.readText(db, target.id, 'test-conversation', false)).text, raw); assert.equal((await s.get(db, target.id)).content, null);
});
test('stale_template_write_retains_repair_without_replacing_current_content', async t => {
  const db = await database(t), target = await s.createTemplate(db, '测试', 'create', null), first = await h.write(db, draft(target.id, template(), 'first'));
  assert.equal(first.status, 'applied'); const stale = await h.write(db, draft(target.id, template().replace('研究回应的问题。', '新的说明。'), 'stale'));
  assert.equal(stale.status, 'conflict'); assert.notEqual(stale.draft, null); assert.deepEqual((await s.get(db, target.id)).content, first.resource.content);
});
test('unbound_reading_cannot_publish_an_unapproved_embedded_template_suggestion', async t => {
  const db = await database(t), target = await paper(db);
  const value = {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'paper_template_v1', paperTemplate: {portraitCandidateId: 'old-portrait', portraitRevision: 1n, fields: [{id: 'question', title: '问题', question: '本文问题', claimIds: []}]}, fields: [{field: 'question', status: 'not_found', statements: []}]};
  const rejected = await h.write(db, draft(target.id, json(value), 'unapproved-suggestion'));
  assert.equal(rejected.status, 'invalid'); assert.ok(rejected.errors[0]!.message.includes('尚未确认并采用')); assert.equal((await s.get(db, target.id)).content, null);
  const repaired = await h.write(db, draft(target.id, reading('固定旧配置仍可编辑。'), 'generic-transition')); assert.equal(repaired.status, 'applied');
});
