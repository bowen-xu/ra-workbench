import {issuesJson, validationIssues} from './remaining-original-fixture.mts';
/** Full original tests/provenance.rs five cases, including every scenario/field and exact frozen quote. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {evidenceWith} from '../../../src/ai/structured-resource-validation.mts';
import {validateWriteWith} from '../../../src/structured-resources/validation.mts';
import {Flow} from '../../../src/ai/structured-resource-validation/flow.mts';
import {sources, fieldSources} from '../../../src/structured-resources/provenance.mts';
import {database, paper, reading, draft, decision, startup, structured as s, hbsSources as h, sql, json, parse, content, object, array, at, assign, failure, scalar} from './remaining-original-fixture.mts';
import {source} from '../writing-resources/test-sources.mts';
import {candidate, candidateFixture, adopt} from './provenance-remaining-original-fixture.mts';
async function validationErrors(action: () => Promise<unknown>): Promise<unknown> {return failure(async () => {try {await action();} catch (cause) {if (cause instanceof Flow) {assert.ok(Flow.isStatic(cause, validationIssues)); throw cause.intoStatic();} throw cause;}});}
test('snapshot_sources_mark_replaced_attachments_stale_without_changing_frozen_quote', async t => {
  const db = await database(t); await paper(db); const original = 'a'.repeat(64), replacement = 'b'.repeat(64);
  for (const sha of [original, replacement]) await db.run(sql('provenance', 0), [sha]);
  for (const index of [1, 2, 3, 4]) await db.run(sql('provenance', index), [original]);
  const first = await evidenceWith(new h.ReadingEvidence(), db, 'paper', 'snapshot'); assert.equal(first.items[0]!.currentAnchorStatus, 'page_level');
  await db.run(sql('provenance', 5), [replacement]); const stale = await evidenceWith(new h.ReadingEvidence(), db, 'paper', 'snapshot'); assert.equal(stale.items[0]!.currentAnchorStatus, 'stale'); assert.equal(stale.items[0]!.contentSha256, original); assert.equal(stale.items[0]!.quoteExact, 'Original frozen text.');
});
test('diagnostics_preserve_exact_quote_index_and_portrait_constraint_path', async t => {
  const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('provenance', 6), [sha]); await db.run(sql('provenance', 7), [sha]); await candidate(db, 'source', 'The   pur- pose.', 'research_question');
  const value = parse(reading('研究问题')); assign(value, ['fields', 0, 'statements', 0, 'evidenceQuotes'], [{evidenceItemId: 'P1-T1', quote: 'pur- pose'}, {evidenceItemId: 'P1-T1', quote: 'purpose'}]);
  const errors = await validationErrors(() => validateWriteWith(new h.Sources(), db, target, json(value), 'source', false));
  assert.ok(Array.isArray(errors)); assert.equal(errors[0].path, '$.fields[0].statements[0].evidenceQuotes[1].quote'); assert.ok(errors[0].message.includes('pur- pose')); assert.ok(errors[0].message.includes('purpose'));
  const portrait = {...target, kind: 'portrait'}, claims = ['genre', 'mode', 'paradigm'].map(id => ({id, dimension: id, label: '不确定', description: '证据不足', certainty: 'uncertain', evidence: []}));
  const body = {kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: '已读摘录', claims, template: [{id: 'question', title: '问题', question: '研究的问题', claimIds: ['missing']}]};
  const rejected = await validationErrors(() => validateWriteWith(h.Sources.rejectingAt(body, '$.template[0].claimIds[0]', '引用的判断 ID 不存在于 claims；请同步修复引用'), db, portrait, json(body), 'source', false));
  assert.ok(Array.isArray(rejected)); assert.equal(rejected[0].path, '$.template[0].claimIds[0]'); assert.ok(rejected[0].message.includes('不存在'));
});
test('partial_generic_presentation_and_extra_manual_units_remain_editable', async t => {
  for (const extra of [false, true]) {
    const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('provenance', 8), [sha]); await db.run(sql('provenance', 9), [sha]); await candidate(db, 'source', 'Original source.', 'research_question'); if (extra) await db.run(sql('provenance', 10), []);
    await s.importLegacyWithEvidence(new h.ReadingEvidence(), db, {requestId: 'partial-generic', catalog: null, paperId: 'paper', presentation: {fields: [{candidateId: 'source', fieldId: 'research_question'}], hiddenUnitIds: []}});
    const imported = await s.get(db, target.id), body = content(imported); assert.equal(array(at(body, 'fields')).length, 6);
    if (extra) {assert.equal(at(body, 'retainedFields', 0, 'field'), 'other'); assert.equal(at(body, 'retainedFields', 0, 'statements', 0, 'text'), '不应丢弃的自由人工正文。');} else assert.equal(Object.hasOwn(object(body), 'retainedFields'), false);
    const input = draft(target.id, json(body), 'edit-generic-import'); input.expectedRevision = imported.revision; input.editorKind = 'human'; const edited = await h.write(db, input); assert.equal(edited.status, 'applied', issuesJson(edited.errors));
  }
});
test('legacy_reading_snapshot_wins_over_absent_or_newer_portrait_and_portrait_only_stays_a_proposal', async t => {
  for (const scenario of ['absent-portrait', 'newer-portrait', 'portrait-only']) {
    const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('provenance', 17), [sha]); await db.run(sql('provenance', 18), [sha]);
    if (scenario !== 'portrait-only') await candidateFixture(db, 'reading-a', 'Original reading source.', 'question', {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'paper_template_v1', paperTemplate: {portraitCandidateId: 'original-portrait', portraitRevision: 1n, fields: [{id: 'question', title: '旧正式标题', question: '旧字段定义', claimIds: []}]}, fields: [{field: 'question', status: 'filled', statements: [{id: 'answer', text: 'Original reading source.', epistemicRole: 'source_paraphrase', evidenceItemIds: ['P1-T1'], evidenceQuotes: [{evidenceItemId: 'P1-T1', quote: 'Original reading source.'}]}]}]});
    if (scenario !== 'absent-portrait') await candidateFixture(db, 'portrait-z', 'Portrait source.', 'question', {kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: '新版画像建议', claims: ['genre', 'mode', 'paradigm'].map(id => ({id, dimension: id, label: '不确定', description: '证据不足。', certainty: 'uncertain', evidence: []})), template: [{id: 'replacement', title: '新画像模板', question: '新版建议字段', claimIds: []}]});
    await s.importLegacyWithEvidence(new h.ReadingEvidence(), db, {requestId: scenario, catalog: null, paperId: 'paper', presentation: null}); const template = await s.ensurePaperTemplate(db, 'paper'), current = await s.get(db, target.id);
    if (scenario === 'portrait-only') {assert.equal(template.content, null); assert.equal(current.content, null); assert.equal(current.templateRef, null); const proposal = (await s.readText(db, template.id, null, false)).draft!; assert.ok(proposal.content.includes('新画像模板'));}
    else {assert.equal(at(content(template), 'fields', 0, 'title'), '旧正式标题', scenario); assert.equal(current.templateRef!.resourceId, template.id); const input = draft(target.id, json(content(current)), `${scenario}-edit`); input.expectedRevision = current.revision; input.editorKind = 'human'; const result = await h.write(db, input); assert.equal(result.status, 'applied', `${scenario}: ${issuesJson(result.errors)}`);}
  }
});
test('mixed_legacy_fields_keep_exact_sources_through_edit_undo_and_template_reactivation', async t => {
  const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('provenance', 19), [sha]); await db.run(sql('provenance', 20), [sha]); await candidate(db, 'candidate-a', 'First exact source.', 'research_question'); await candidate(db, 'candidate-b', 'Different exact source.', 'approach');
  await s.importStartupWithEvidence(new h.ReadingEvidence(), db, {catalog: null, contexts: [], presentations: [{paperId: 'paper', presentation: {fields: ['research_question', 'approach', 'key_result', 'conclusion', 'limitation', 'open_question'].map(field => ({candidateId: field === 'research_question' ? 'candidate-a' : 'candidate-b', fieldId: field})), hiddenUnitIds: []}}]}, source());
  const imported = await s.get(db, target.id); assert.notEqual(at(content(imported), 'fields', 0, 'statements', 0, 'id'), at(content(imported), 'fields', 1, 'statements', 0, 'id')); assert.equal(await scalar(db, sql('provenance', 21)), 'statement');
  const sourceRows = await sources(new h.ReadingEvidence(), db, imported), question = array(sourceRows).find(item => array(at(item, 'fieldIds')).includes('research_question')); assert.ok(question); assert.equal(at(question, 'quoteExact'), 'First exact source.');
  const kept = await decision(db, imported, 'keep'), verified = await decision(db, kept, 'verify', null, ['research_question']), moved = await adopt(db, verified, ['approach'], 'move-inactive');
  assert.deepEqual(await fieldSources(db, moved.id, moved.revision, '$retained:research_question'), ['candidate-a']); assert.ok(moved.reviewedFieldIds.includes('$retained:research_question'));
  const restored = await adopt(db, moved, ['research_question', 'approach'], 'restore-active'); assert.deepEqual(await fieldSources(db, restored.id, restored.revision, 'research_question'), ['candidate-a']); assert.ok(restored.reviewedFieldIds.includes('research_question'));
  const wrong = structuredClone(content(restored)); assign(wrong, ['fields', 0, 'statements', 0, 'evidenceQuotes', 0, 'quote'], 'Different exact source.'); const invalid = draft(restored.id, json(wrong), 'cross-source-quote'); invalid.expectedRevision = restored.revision; assert.equal((await h.write(db, invalid)).status, 'invalid');
  const input = draft(restored.id, json(content(restored)), 'repair-mixed'); input.expectedRevision = restored.revision; const repaired = await h.write(db, input); assert.equal(repaired.status, 'applied', issuesJson(repaired.errors));
});
