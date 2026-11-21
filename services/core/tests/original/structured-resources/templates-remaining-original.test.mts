import {issuesJson} from './remaining-original-fixture.mts';
/** Original tests/templates.rs publication, ownership, retention/reactivation and exact source validation. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {BoundaryError} from '../../../src/hbs-storage/boundary.mts';
import {database, paper, reading, template, draft, decision, structured as s, hbsSources as h, sql, json, parse, content, baseline, object, array, at, assign, failure, type Connection} from './remaining-original-fixture.mts';
async function published(db: Connection, fields: readonly string[], request: string): Promise<s.Resource> {const target = await s.createTemplate(db, '字段模板', `${request}-create`, null); const body = {kind: 'reading_template_v1', schemaVersion: 1n, name: '字段模板', fields: fields.map(id => ({id, title: id, question: `${id}的内容。`}))}; const proposed = await h.write(db, draft(target.id, json(body), request)); assert.equal(proposed.status, 'applied'); return proposed.resource;}
function adoption(target: s.Resource, template: s.Resource, confirmed: boolean, request: string): s.AdoptionDraft {assert.notEqual(target.paperId, null); return {paperId: target.paperId!, templateId: template.id, templateRevision: template.revision, expectedRevision: target.revision, confirmed, requestId: request};}
test('first_empty_adoption_is_automatic_but_existing_binding_or_body_requires_confirmation', async t => {
  const db = await database(t), target = await paper(db), first = await published(db, ['research_question'], 'first-template'), second = await published(db, ['key_result'], 'second-template');
  const adopted = await h.adopt(db, adoption(target, first, false, 'auto-first')); assert.equal(adopted.content, null); assert.equal(adopted.reviewBaseline, null); assert.equal(adopted.templateRef!.resourceId, first.id);
  await failure(() => h.adopt(db, adoption(adopted, second, false, 'no-silent-switch'))); const switched = await h.adopt(db, adoption(adopted, second, true, 'confirmed-switch')); assert.equal(switched.templateRef!.resourceId, second.id);
  await db.run(sql('templates', 0), []); const populated = await s.findByPaper(db, 'populated-paper', 'structuredReading'), saved = (await h.write(db, draft(populated.id, reading('已有正文。'), 'existing-body'))).resource;
  await failure(() => h.adopt(db, adoption(saved, first, false, 'no-silent-body-change')));
});
test('paper_owned_template_cannot_be_bound_to_another_paper', async t => {
  const db = await database(t), target = await paper(db); await db.run(sql('templates', 1), []); const own = await s.ensurePaperTemplate(db, 'other-paper');
  const saved = (await h.write(db, draft(own.id, template(), 'own-template-write'))).resource; await failure(() => h.adopt(db, adoption(target, saved, true, 'wrong-paper'))); assert.equal((await s.get(db, target.id)).templateRef, null);
});
test('template_switch_retains_old_field_bodies_diff_and_verification_and_can_reactivate_them', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('原判断。'), 'generate'))).resource;
  const kept = await decision(db, generated, 'keep'), verified = await decision(db, kept, 'verify', null, ['research_question']);
  const update = draft(target.id, reading('新的待审判断。'), 'edit'); update.expectedRevision = verified.revision; const changed = (await h.write(db, update)).resource;
  const fewer = await published(db, ['key_result'], 'fewer-fields'), adopted = await h.adopt(db, adoption(changed, fewer, true, 'remove-field')), body = content(adopted);
  assert.equal(array(at(body, 'fields')).length, 1); const retained = array(at(body, 'retainedFields')).find(v => at(v, 'field') === 'research_question'); assert.ok(retained); assert.equal(at(retained, 'statements', 0, 'text'), '新的待审判断。'); assert.ok(adopted.pendingFieldIds.includes('$retained:research_question'));
  const savedBaseline = array(at(baseline(adopted), 'retainedFields')).find(v => at(v, 'field') === 'research_question'); assert.ok(savedBaseline); assert.equal(at(savedBaseline, 'statements', 0, 'text'), '原判断。');
  const regeneratedBody = structuredClone(body); delete object(regeneratedBody).retainedFields; const input = draft(target.id, json(regeneratedBody), 'regenerate-without-old-fields'); input.expectedRevision = adopted.revision;
  const regenerated = await h.write(db, input); assert.equal(regenerated.status, 'applied', issuesJson(regenerated.errors)); assert.deepEqual(at(content(regenerated.resource), 'retainedFields'), at(body, 'retainedFields'));
  const restored = await decision(db, regenerated.resource, 'undo', null, ['$retained:research_question']); assert.ok(restored.reviewedFieldIds.includes('$retained:research_question'));
  const reactivatedTemplate = await published(db, ['research_question', 'key_result'], 'restore-fields'), reactivated = await h.adopt(db, adoption(restored, reactivatedTemplate, true, 'restore-field'));
  const active = array(at(content(reactivated), 'fields')); assert.equal(at(active[0]!, 'field'), 'research_question'); assert.equal(at(active[0]!, 'statements', 0, 'text'), '原判断。'); assert.ok(reactivated.reviewedFieldIds.includes('research_question'));
  assert.equal(array(at(content(reactivated), 'retainedFields')).some(v => at(v, 'field') === 'research_question'), false);
});
test('adopting_a_template_rejects_invalid_derived_fact_body_until_exact_quotes_are_supplied', async t => {
  const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('templates', 2), [sha]); await db.run(sql('templates', 3), [sha]); await db.run(sql('templates', 4), [sha]);
  const body = parse(reading('A factual source sentence.')); assign(body, ['fields', 0, 'statements', 0, 'epistemicRole'], 'source_paraphrase'); assign(body, ['fields', 0, 'statements', 0, 'evidenceItemIds'], ['anchor']);
  const input = draft(target.id, json(body), 'generic-fact'); input.sourceSnapshotId = 'anchor:anchor'; const original = (await h.write(db, input)).resource; assert.equal(original.templateRef, null); assert.notEqual(original.content, null);
  const global = await published(db, ['research_question'], 'fact-template');
  async function rejectDerived(template: s.Resource, request: string): Promise<void> {const error = await failure(async () => {try {await s.adoptTemplateWith(h.Sources.rejectingAt({kind: 'paper_overview_unit_v1'}, '$', '陈述 question-1 必须为每个引用来源提供一条连续原文摘录'), db, adoption(original, template, true, request));} catch (cause) {if (cause instanceof BoundaryError) {assert.ok(BoundaryError.isStatic(cause, (value): value is s.Error => value instanceof s.Error)); throw cause.intoStatic();} throw cause;}}); assert.ok(error instanceof s.Error); assert.equal(error.kind, 'Invalid');}
  await rejectDerived(global, 'invalid-derived'); const unchanged = await s.get(db, target.id); assert.equal(unchanged.revision, original.revision); assert.deepEqual(unchanged.content, original.content); assert.equal(unchanged.templateRef, null);
  const own = await s.ensurePaperTemplate(db, 'paper'), proposalBody = {kind: 'reading_template_v1', schemaVersion: 1n, name: '本文事实模板', fields: [{id: 'research_question', title: '问题', question: '研究问题是什么？'}]};
  const savedTemplate = (await h.write(db, draft(own.id, json(proposalBody), 'own-fact-template'))).resource; await rejectDerived(savedTemplate, 'invalid-own-derived'); assert.deepEqual((await s.get(db, target.id)).content, original.content);
  assign(body, ['fields', 0, 'statements', 0, 'evidenceQuotes'], [{evidenceItemId: 'anchor', quote: 'A factual source sentence.'}]); const repair = draft(target.id, json(body), 'fact-quotes'); repair.expectedRevision = original.revision; repair.sourceSnapshotId = 'anchor:anchor'; const repaired = (await h.write(db, repair)).resource;
  const adopted = await h.adopt(db, adoption(repaired, global, true, 'valid-derived')); assert.equal(adopted.templateRef!.resourceId, global.id); assert.equal(at(content(adopted), 'fields', 0, 'statements', 0, 'evidenceQuotes', 0, 'quote'), 'A factual source sentence.');
});
