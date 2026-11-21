import {issuesJson} from './remaining-original-fixture.mts';
/** Original tests/profiles.rs three full cases and real deployed profile resolution. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {resolve} from '../../../src/structured-resources/legacy-profiles.mts';
import {source} from '../writing-resources/test-sources.mts';
import {database, paper, draft, startup, structured as s, hbsSources as h, sql, json, content, array, at} from './remaining-original-fixture.mts';
import {candidateFixture} from './provenance-remaining-original-fixture.mts';
test('all_deployed_profiles_map_to_distinct_stable_exact_global_versions', async t => {
  const db = await database(t), imported = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()); assert.equal(imported.importedTemplateCount, 3n); const ids = new Set<string>();
  for (const [id, label] of [['generic_overview', '通用阅读'], ['technical_empirical', '技术／实证'], ['philosophical_conceptual', '哲学／概念']] as const) {const template = await resolve(db, id, 1n); assert.equal(ids.has(template.id), false); ids.add(template.id); assert.equal(template.revision, 1n); assert.equal(at(content(template), 'name'), label); assert.ok(array(at(content(template), 'fields')).every(field => {const question = at(field, 'question'); assert.equal(typeof question, 'string'); return String(question).endsWith('？');}));}
  const repeated = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()); assert.equal(repeated.importedTemplateCount, 0n); const after = new Set<string>(); for (const id of ['generic_overview', 'technical_empirical', 'philosophical_conceptual']) after.add((await resolve(db, id, 1n)).id); assert.deepEqual(ids, after);
});
test('frozen_profile_composition_and_manual_body_migrate_to_an_editable_paper_template', async t => {
  const db = await database(t), target = await paper(db), sha = 'a'.repeat(64); await db.run(sql('profiles', 0), [sha]); await db.run(sql('profiles', 1), [sha]);
  const candidate = {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'reviewed_profile_composition_v1', profileRefs: [{profileId: 'technical_empirical', profileVersion: 1n}, {profileId: 'philosophical_conceptual', profileVersion: 1n}], fields: [{field: 'research_question', status: 'filled', statements: [{id: 'question', text: 'Frozen profile source.', epistemicRole: 'source_paraphrase', evidenceItemIds: ['P1-T1']}]}, {field: 'argument', status: 'not_found', statements: []}]};
  await candidateFixture(db, 'frozen-profile-source', 'Frozen profile source.', 'research_question', candidate); await db.run(sql('profiles', 2), [json([{profileId: 'generic_overview', profileVersion: 1n}])]); await db.run(sql('profiles', 3), []);
  await s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()); const saved = await s.get(db, target.id), template = await s.getVersion(db, saved.templateRef!.resourceId, saved.templateRef!.revision);
  assert.equal(template.paperId, 'paper'); assert.equal(at(content(template), 'fields', 1, 'id'), 'argument'); const body = content(saved); assert.equal(at(body, 'profileId'), 'paper_template_v1'); assert.equal(at(body, 'fields', 0, 'statements', 0, 'evidenceQuotes', 0, 'quote'), 'Frozen profile source.'); assert.equal(at(body, 'fields', 1, 'statements', 0, 'text'), '既有人工论证正文。');
  const input = draft(target.id, json(body), 'edit-composed-import'); input.expectedRevision = saved.revision; input.editorKind = 'human'; const edited = await h.write(db, input); assert.equal(edited.status, 'applied', issuesJson(edited.errors));
});
test('explicitly_selected_single_profile_without_body_binds_its_exact_global_version', async t => {
  const db = await database(t), target = await paper(db); await db.run(sql('profiles', 4), [json([{profileId: 'philosophical_conceptual', profileVersion: 1n}])]); const result = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()); assert.equal(result.importedPaperCount, 1n);
  const selected = await s.get(db, target.id), template = await resolve(db, 'philosophical_conceptual', 1n); assert.equal(selected.content, null); assert.equal(selected.templateRef!.resourceId, template.id);
});
