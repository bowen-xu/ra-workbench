/** Original tests/startup.rs six full cases; deferred owners and authoritative configuration remain distinct. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {imported, importedTemplate} from '../../../src/structured-resources/legacy.mts';
import {persistRevision} from '../../../src/structured-resources/repository.mts';
import {readIn} from '../../../src/agent/context-session/configuration.mts';
import {StartupImportResultSerde} from '../../../src/structured-resources/model.mts';
import {source} from '../writing-resources/test-sources.mts';
import {database, paper, reading, draft, startup, structured as s, hbsSources as h, sql, json, parse, content, object, failure, rejectsKind, scalar, v4, type Connection} from './remaining-original-fixture.mts';
async function manual(db: Connection, paper: string): Promise<void> {await db.run(sql('startup', 0), [`unit-${paper}`, paper]);}
test('startup_imports_unopened_manual_papers_and_failed_work_can_be_retried_idempotently', async t => {
  const db = await database(t), target = await paper(db); await manual(db, 'paper'); await db.exec(sql('startup', 1)); const input = startup(); input.catalog = {some: {templates: [{id: 'old-template', label: '旧模板', fields: [{id: 'question', title: '问题', question: '所回应的问题。'}]}]}};
  await failure(() => s.importStartupWithEvidence(new h.ReadingEvidence(), db, structuredClone(input), source())); assert.equal(await imported(db, 'paper:paper'), false); assert.equal((await s.get(db, target.id)).content, null); await db.exec(sql('startup', 2));
  const result = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, structuredClone(input), source()); assert.equal(result.importedPaperCount, 1n); assert.equal(result.importedTemplateCount, 0n); const saved = await s.get(db, target.id); assert.ok(json(content(saved)).includes('原先的人工正文。'));
  // Original restart inspects imported identity/marker rather than rewriting its formal payload.
  await db.run(sql('startup', 3), [target.id]); const repeated = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, input, source()); assert.equal(repeated.importedPaperCount, 0n); assert.equal((await s.get(db, target.id)).revision, saved.revision);
});
test('legacy_write_and_adoption_guards_preserve_the_raw_draft_until_startup_finishes', async t => {
  const db = await database(t), target = await paper(db); await manual(db, 'paper'); await rejectsKind(() => s.requireLegacyImported(db, 'paper'), 'LegacyImportRequired');
  const rejected = await h.write(db, draft(target.id, reading('尚未迁移时的写入。'), 'too-early')); assert.equal(rejected.errors[0]!.code, 'legacy_import_required'); assert.equal((await s.get(db, target.id)).revision, 0n); assert.notEqual(rejected.draft, null);
  const template = await importedTemplate(db, 'global', '模板', [{id: 'question', title: '问题', question: '问题？'}]); await rejectsKind(() => h.adopt(db, {paperId: 'paper', templateId: template.id, templateRevision: template.revision, expectedRevision: 0n, confirmed: true, requestId: 'too-early-adopt'}), 'LegacyImportRequired');
  await s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()); await s.requireLegacyImported(db, 'paper'); assert.notEqual((await s.readText(db, target.id, 'test-conversation', false)).draft, null); assert.ok(json(content(await s.get(db, target.id))).includes('原先的人工正文。'));
});
test('late_legacy_import_reports_recovery_conflict_without_overwriting_or_marking_success', async t => {
  const db = await database(t), target = await paper(db); await manual(db, 'paper'); target.content = {some: parse(reading('已抢先写入的新正文。'))}; target.reviewBaseline = structuredClone(target.content); target.revision = 1n; await persistRevision(db, target, 'human', null, []);
  await rejectsKind(() => s.importStartupWithEvidence(new h.ReadingEvidence(), db, startup(), source()), 'LegacyImportConflict'); assert.equal(await imported(db, 'paper:paper'), false); assert.deepEqual((await s.get(db, target.id)).content, target.content); assert.equal(await scalar(db, sql('startup', 4)), '原先的人工正文。');
});
test('first_canonical_write_marks_empty_legacy_state_before_future_history_projections', async t => {
  const db = await database(t), target = await paper(db); assert.equal(await imported(db, 'paper:paper'), false); const first = (await h.write(db, draft(target.id, reading('第一轮。'), 'first-canonical'))).resource; assert.equal(await imported(db, 'paper:paper'), true);
  await manual(db, 'paper'); await s.requireLegacyImported(db, 'paper'); const input = draft(target.id, reading('下一轮。'), 'next-canonical'); input.expectedRevision = first.revision; assert.equal((await h.write(db, input)).status, 'applied');
});
test('absent_domain_owners_keep_legacy_work_pending_while_core_startup_continues', async t => {
  const db = await database(t), target = await paper(db); await manual(db, 'paper'); const core = v4(), writing = v4(), authoritative = v4(), manuscript = v4(), empty = {schemaVersion: 1n, persistent: [], temporary: []};
  for (const conversation of [core, writing, authoritative]) await db.run(sql('startup', 5), [conversation]); await db.run(sql('startup', 6), [authoritative, json(empty)]); await db.exec(sql('startup', 7)); await db.run(sql('startup', 8), [manuscript]); await db.run(sql('startup', 9), [manuscript, 'a'.repeat(64)]);
  const writingState = {schemaVersion: 1n, persistent: [{label: 'main.tex', resource: {kind: 'manuscriptFile', resourceId: manuscript, path: 'main.tex'}}], temporary: []}, input = startup();
  input.catalog = {some: {templates: [{id: 'retained-template', label: 'Retained template', fields: [{id: 'question', title: 'Question', question: 'What is known?'}]}]}}; input.contexts = [{conversationId: core, state: structuredClone(empty)}, {conversationId: writing, state: structuredClone(writingState)}, {conversationId: authoritative, state: 'corrupt cache must not replace native authority'}];
  for (let attempt = 0; attempt < 2; attempt++) {const pending = await s.importStartup(null, db, structuredClone(input), null); assert.deepEqual(pending.paperIds, []); assert.deepEqual(pending.deferredPaperIds, ['paper']); assert.deepEqual(pending.deferredContextIds, [writing]); assert.equal(pending.importedPaperCount, 0n); assert.equal(pending.importedContextCount, attempt === 0 ? 1n : 0n); assert.equal(pending.importedTemplateCount, attempt === 0 ? 4n : 0n); assert.equal(await imported(db, 'paper:paper'), false); assert.equal((await s.get(db, target.id)).content, null); assert.equal(await readIn(db, writing), null); assert.deepEqual((await readIn(db, core))!.state, empty);}
  const restored = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, structuredClone(input), source()); assert.equal(restored.importedPaperCount, 1n); assert.equal(restored.importedContextCount, 1n); assert.deepEqual(restored.deferredPaperIds, []); assert.deepEqual(restored.deferredContextIds, []); assert.deepEqual((await readIn(db, writing))!.state, writingState); assert.ok(json(content(await s.get(db, target.id))).includes('原先的人工正文。'));
  const repeated = await s.importStartupWithEvidence(new h.ReadingEvidence(), db, input, source()); assert.deepEqual([repeated.importedPaperCount, repeated.importedContextCount], [0n, 0n]); const wire = parse(Buffer.from(StartupImportResultSerde.encode(repeated)).toString('utf8')); assert.equal(Object.hasOwn(object(wire), 'deferredPaperIds'), false);
});
test('fresh_core_startup_imports_real_templates_without_domain_sources', async t => {
  const db = await database(t), imported = await s.importStartup(null, db, startup(), null); assert.equal(imported.importedTemplateCount, 3n); assert.equal(imported.importedPaperCount, 0n); assert.deepEqual(imported.deferredPaperIds, []); assert.deepEqual(imported.deferredContextIds, []);
});
