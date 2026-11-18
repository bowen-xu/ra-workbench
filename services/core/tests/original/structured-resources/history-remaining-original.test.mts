/** Original tests/history.rs, exact transition order and full baseline/repair assertions. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {database, paper, reading, draft, decision, structured as s, hbsSources as h, rejectsKind, type Connection} from './remaining-original-fixture.mts';
function restore(db: Connection, current: s.Resource, operation: bigint, direction: string, request: string): Promise<s.Resource> {return h.restore(db, {resourceId: current.id, expectedRevision: current.revision, operationRevision: operation, direction, requestId: request});}
test('clear_is_reversible_without_reconstructing_the_old_review_baseline', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('pending'), 'generate'))).resource;
  const cleared = await decision(db, generated, 'clear'), restored = await restore(db, cleared, cleared.revision, 'undo', 'undo-clear');
  assert.deepEqual(restored.content, generated.content); assert.deepEqual(restored.reviewBaseline, generated.reviewBaseline); assert.deepEqual(restored.pendingFieldIds, generated.pendingFieldIds);
  const redone = await restore(db, restored, cleared.revision, 'redo', 'redo-clear'); assert.equal(redone.content, null); assert.equal(redone.reviewBaseline, null); assert.deepEqual(redone.pendingFieldIds, []);
});
test('manual_edits_and_keep_replay_exact_baselines_without_losing_repair_drafts', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('original'), 'generate'))).resource;
  const clean = await decision(db, generated, 'keep', 'all'); const input = draft(target.id, reading('edited'), 'human'); input.expectedRevision = clean.revision; input.editorKind = 'human';
  const edited = (await h.write(db, input)).resource, kept = await decision(db, edited, 'keep', 'all'); const invalid = draft(target.id, '{invalid', 'raw-repair'); invalid.expectedRevision = kept.revision; await h.write(db, invalid);
  const pending = await restore(db, kept, kept.revision, 'undo', 'undo-keep'); assert.deepEqual(pending.content, edited.content); assert.deepEqual(pending.reviewBaseline, edited.reviewBaseline); assert.deepEqual(pending.pendingFieldIds, edited.pendingFieldIds);
  const old = await restore(db, pending, edited.revision, 'undo', 'undo-edit'); assert.deepEqual(old.content, clean.content); assert.deepEqual(old.reviewBaseline, clean.reviewBaseline);
  const redone = await restore(db, old, edited.revision, 'redo', 'redo-edit'); assert.deepEqual(redone.content, edited.content); assert.deepEqual(redone.reviewBaseline, edited.reviewBaseline);
  const accepted = await restore(db, redone, kept.revision, 'redo', 'redo-keep'); assert.deepEqual(accepted.content, kept.content); assert.deepEqual(accepted.reviewBaseline, kept.reviewBaseline); assert.deepEqual(accepted.pendingFieldIds, []);
  assert.equal((await s.readText(db, target.id, 'test-conversation', false)).text, '{invalid'); assert.equal((await restore(db, redone, kept.revision, 'redo', 'redo-keep')).revision, accepted.revision);
});
test('stale_or_agent_history_cannot_overwrite_new_content_or_publish_a_template', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('original'), 'generate'))).resource;
  await rejectsKind(() => restore(db, generated, generated.revision, 'undo', 'undo-agent'), 'Invalid');
  const kept = await decision(db, generated, 'keep', 'all'), input = draft(target.id, reading('another writer'), 'outside'); input.expectedRevision = kept.revision; const changed = (await h.write(db, input)).resource;
  await rejectsKind(() => restore(db, kept, kept.revision, 'undo', 'stale-version'), 'Conflict'); await rejectsKind(() => restore(db, changed, kept.revision, 'undo', 'stale-transition'), 'Conflict');
  assert.deepEqual((await s.get(db, target.id)).content, changed.content); const template = await s.ensurePaperTemplate(db, 'paper'); await rejectsKind(() => restore(db, template, 1n, 'undo', 'template'), 'Invalid');
});
test('first_human_write_can_restore_empty_identity_and_redo_the_saved_document', async t => {
  const db = await database(t), target = await paper(db), input = draft(target.id, reading('manual first body'), 'human-first'); input.editorKind = 'human';
  const written = (await h.write(db, input)).resource, empty = await restore(db, written, written.revision, 'undo', 'undo-first'); assert.equal(empty.id, target.id); assert.equal(empty.content, null);
  const redone = await restore(db, empty, written.revision, 'redo', 'redo-first'); assert.deepEqual(redone.content, written.content); assert.deepEqual(redone.reviewBaseline, written.reviewBaseline);
});
