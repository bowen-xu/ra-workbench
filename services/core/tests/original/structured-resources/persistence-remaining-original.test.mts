/** Original tests/persistence.rs five cases, real file reopen and publication triggers. */
import test from 'node:test'; import assert from 'node:assert/strict'; import {join} from 'node:path';
import {importedTemplate} from '../../../src/structured-resources/legacy.mts';
import {stage} from '../../../src/structured-resources/write-ahead.mts';
import {WriteDraftSerde, DraftSerde, WriteResultSerde} from '../../../src/structured-resources/model.mts';
import {database, directory, paper, template, reading, draft, decision, structured as s, hbsSources as h, sql, count, rows, failure, openDatabase, migrate} from './remaining-original-fixture.mts';
test('permanent_paper_deletion_cleans_owned_templates_without_exposing_them_globally', async t => {
  const db = await database(t), target = await paper(db), owned = await s.ensurePaperTemplate(db, 'paper'), published = (await h.write(db, draft(owned.id, template(), 'owned-template'))).resource;
  const global = await importedTemplate(db, 'global-keep', 'Global', [{id: 'question', title: 'Question', question: 'Question?'}]);
  const input = draft(owned.id, '{draft survives only until purge', 'owned-draft'); input.expectedRevision = published.revision; assert.equal((await h.write(db, input)).status, 'invalid');
  await db.run(sql('persistence', 0), ['a'.repeat(64)]); await db.run(sql('persistence', 1), [owned.id, published.revision]); await db.run(sql('persistence', 2), []);
  await failure(() => s.get(db, owned.id)); assert.equal(await count(db, sql('persistence', 3), [owned.id]), 1n);
  await db.run(sql('persistence', 4), []); await failure(() => s.get(db, target.id)); await failure(() => s.get(db, owned.id)); await s.get(db, global.id);
  for (const table of ['structured_resource_drafts', 'structured_resource_operations', 'structured_resource_write_intents', 'structured_resource_receipts']) assert.equal(await count(db, sql('persistence', 5).replace('{table}', table), [owned.id]), 0n, table);
  assert.equal(await count(db, sql('persistence', 6)), 0n); assert.equal((await rows(db, sql('persistence', 7))).length, 0);
});
test('raw_write_ahead_survives_prevalidation_crash_and_resumes_the_same_intent_once', async t => {
  const path = join(await directory(t), 'phase-one.sqlite3'); let db = await openDatabase(path); await migrate(db);
  const target = await paper(db), input = draft(target.id, reading('崩溃前已持久化的内容。'), 'resume-intent'), fingerprint = s.hash(s.encode(input, WriteDraftSerde));
  const staged = await stage(db, input, fingerprint); assert.equal(await s.queryOutcome(db, input.requestId), null); await db.close();
  db = await openDatabase(path); t.after(async () => {if (db.open) await db.close();}); await migrate(db);
  assert.equal(s.encode((await s.readText(db, target.id, 'test-conversation', false)).draft!, DraftSerde), s.encode(staged, DraftSerde));
  const applied = await h.write(db, structuredClone(input)); assert.equal(applied.status, 'applied'); assert.equal(applied.resource.revision, 1n);
  assert.equal(s.encode(await h.write(db, input), WriteResultSerde), s.encode(applied, WriteResultSerde)); assert.equal(await count(db, sql('persistence', 8)), 1n);
});
test('failed_publication_retains_draft_and_never_reports_a_false_receipt', async t => {
  const db = await database(t), target = await paper(db); await db.exec(sql('persistence', 9));
  const failed = await h.write(db, draft(target.id, reading('保存失败但内容保留。'), 'fail-publish'));
  assert.equal(failed.status, 'invalid'); assert.equal(failed.errors[0]!.code, 'storage_error'); assert.equal(failed.receipt, null); assert.equal((await s.get(db, target.id)).revision, 0n);
  assert.equal((await s.readText(db, target.id, 'test-conversation', false)).text, reading('保存失败但内容保留。'));
  assert.equal(await s.appliedContentForSubmission(db, 'test-conversation', 'submission', target.id), null); await db.exec(sql('persistence', 10));
  const input = draft(target.id, reading('保存失败但内容保留。'), 'retry-publication'); input.expectedDraftRevision = failed.draft!.revision; const published = await h.write(db, input);
  assert.equal(published.status, 'applied'); assert.equal((await s.readText(db, target.id, 'test-conversation', false)).draft, null); assert.deepEqual(await s.appliedContentForSubmission(db, 'test-conversation', 'submission', target.id), published.resource.content);
});
test('paper_template_saves_diff_without_mutating_reading_binding', async t => {
  const db = await database(t), readingResource = await paper(db), target = await s.ensurePaperTemplate(db, 'paper'), result = await h.write(db, draft(target.id, template(), 'template-diff'));
  assert.equal(result.status, 'applied'); assert.ok(result.resource.pendingFieldIds.length > 0); assert.equal((await s.get(db, readingResource.id)).templateRef, null); assert.deepEqual((await decision(db, result.resource, 'keep', 'all')).pendingFieldIds, []);
});
test('concurrent_reading_edit_is_not_overwritten_by_template_save', async t => {
  const db = await database(t), readingResource = await paper(db), target = await s.ensurePaperTemplate(db, 'paper');
  const current = (await h.write(db, draft(readingResource.id, reading('同时编辑正文。'), 'reading-edit'))).resource;
  const result = await h.write(db, draft(target.id, template(), 'template-save')); assert.equal(result.status, 'applied'); assert.deepEqual((await s.get(db, current.id)).content, current.content);
});
