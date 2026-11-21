/** Full eight original tests/review.rs cases; expected HBS semantics unchanged. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {replaceFields, pending} from '../../../src/structured-resources/content.mts';
import {getVersion} from '../../../src/structured-resources/repository.mts';
import {BoundaryError} from '../../../src/hbs-storage/boundary.mts';
import {database, paper, reading, draft, decision, structured as s, hbsSources as h, json, parse, content, object, array, at, failure} from './remaining-original-fixture.mts';
test('clear_saves_empty_baseline_and_identical_regeneration_is_pending_after_reopen', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('相同内容。'), 'generate'))).resource;
  const accepted = await decision(db, generated, 'keep', 'all'), verified = await decision(db, accepted, 'verify', null, ['research_question']), cleared = await decision(db, verified, 'clear');
  const reopened = await s.get(db, target.id); assert.equal(reopened.revision, cleared.revision); assert.equal(reopened.content, null); assert.equal(reopened.reviewBaseline, null); assert.deepEqual(reopened.pendingFieldIds, []); assert.deepEqual(reopened.reviewedFieldIds, []); assert.deepEqual(reopened.templateRef, verified.templateRef);
  assert.deepEqual((await getVersion(db, target.id, verified.revision)).content, verified.content);
  const input = draft(target.id, reading('相同内容。'), 'regenerate'); input.expectedRevision = reopened.revision; const regenerated = (await h.write(db, input)).resource;
  assert.equal(regenerated.reviewBaseline, null); assert.ok(regenerated.pendingFieldIds.includes('research_question')); assert.deepEqual((await decision(db, regenerated, 'keep', 'unreviewed')).pendingFieldIds, []);
});
test('clean_human_edit_clears_old_verification_protection_before_the_next_agent_change', async t => {
  const db = await database(t), target = await paper(db), initial = draft(target.id, reading('人工第一版。'), 'human-first'); initial.editorKind = 'human';
  const clean = (await h.write(db, initial)).resource, verified = await decision(db, clean, 'verify', null, ['research_question']);
  const input = draft(target.id, reading('人工修改并取消校验。'), 'human-clean-edit'); input.editorKind = 'human'; input.expectedRevision = verified.revision;
  const edited = (await h.write(db, input)).resource; assert.deepEqual(edited.pendingFieldIds, []); assert.deepEqual(edited.reviewedFieldIds, []);
  const next = draft(target.id, reading('Agent新内容。'), 'agent-next'); next.expectedRevision = edited.revision;
  const nextPending = (await h.write(db, next)).resource; assert.deepEqual((await decision(db, nextPending, 'keep', 'unreviewed')).pendingFieldIds, []);
});
test('invalid_partial_first_generation_undo_is_rejected_and_whole_generation_undo_remains_available', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('初次生成。'), 'initial'))).resource;
  const kept = await decision(db, generated, 'keep', null, ['research_question']);
  const error = await failure(async () => {try {await s.reviewWith(h.Sources.rejectingAt({}, '$', 'declared incomplete partial-undo response'), db, {resourceId: target.id, expectedRevision: kept.revision, requestId: 'bad-partial', action: 'undo', fieldIds: null, scope: 'all'}, s.ReviewRoute.Static);} catch (cause) {if (cause instanceof BoundaryError) {assert.ok(BoundaryError.isStatic(cause, (value): value is s.Error => value instanceof s.Error)); throw cause.intoStatic();} throw cause;}});
  assert.ok(String(error).includes('撤销快捷键')); assert.equal((await s.get(db, target.id)).revision, kept.revision);
  const undone = await decision(db, kept, 'undoGeneration'); assert.equal(undone.content, null); assert.equal(undone.reviewBaseline, null);
});
test('resolving_one_field_preserves_the_independent_order_diff', () => {
  const original = {fields: [{field: 'a', text: 'A'}, {field: 'b', text: 'B'}], kind: 'test'}, changed = {fields: [{field: 'b', text: 'B2'}, {field: 'a', text: 'A'}], kind: 'test'};
  const baseline = replaceFields({some: structuredClone(original)}, {some: changed}, ['b'], true); assert.deepEqual(pending({some: changed}, baseline), ['$order']);
  const restored = replaceFields({some: structuredClone(changed)}, {some: original}, ['b'], false); assert.deepEqual(pending(restored, {some: original}), ['$order']); assert.equal(at(restored!.some, 'fields', 0, 'field'), 'b');
});
test('keep_unreviewed_preserves_verified_diff_and_undo_restores_exact_review_state', async t => {
  const db = await database(t), target = await paper(db), original = (await h.write(db, draft(target.id, reading('材料不足，尚不确定研究问题。'), 'initial'))).resource;
  const kept = await decision(db, original, 'keep'), verified = await decision(db, kept, 'verify', null, ['research_question']);
  const input = draft(target.id, reading('新的不确定判断。'), 'edit'); input.expectedRevision = verified.revision; const edited = (await h.write(db, input)).resource;
  assert.equal(edited.reviewedFieldIds.includes('research_question'), false); const partial = await decision(db, edited, 'keep', 'unreviewed'); assert.ok(partial.pendingFieldIds.includes('research_question'));
  const restored = await decision(db, partial, 'undo', null, ['research_question']); assert.ok(restored.reviewedFieldIds.includes('research_question')); assert.deepEqual(restored.content, kept.content); assert.deepEqual(restored.pendingFieldIds, []);
});
test('human_edits_synchronize_clean_baseline_but_preserve_an_existing_agent_diff', async t => {
  const db = await database(t), target = await paper(db), first = draft(target.id, reading('原判断。'), 'human-initial'); first.editorKind = 'human'; const clean = (await h.write(db, first)).resource; assert.deepEqual(clean.pendingFieldIds, []);
  const agent = draft(target.id, reading('Agent的新判断。'), 'agent-edit'); agent.expectedRevision = clean.revision; const diff = (await h.write(db, agent)).resource;
  const human = draft(target.id, reading('人工继续修改同一待审字段。'), 'human-edit'); human.expectedRevision = diff.revision; human.editorKind = 'human'; const edited = (await h.write(db, human)).resource;
  assert.deepEqual(edited.reviewBaseline, clean.content); assert.deepEqual(edited.pendingFieldIds, ['research_question']); assert.deepEqual((await decision(db, edited, 'undo')).content, clean.content);
});
test('first_generation_undo_all_restores_absent_content_while_retaining_identity', async t => {
  const db = await database(t), target = await paper(db), generated = (await h.write(db, draft(target.id, reading('尚不确定。'), 'initial'))).resource;
  const ids = [...generated.pendingFieldIds].reverse(), restored = await decision(db, generated, 'undo', null, ids); assert.equal(restored.id, target.id); assert.equal(restored.content, null); assert.deepEqual(restored.pendingFieldIds, []);
});
test('coverage_and_order_changes_have_independent_diff_chunks', async t => {
  const db = await database(t); await paper(db); const target = await s.findByPaper(db, 'paper', 'portrait');
  const value = {kind: 'paper_portrait_v1', schemaVersion: 1n, coverage: '初始覆盖范围。', claims: ['genre', 'mode', 'paradigm'].map(id => ({id, dimension: id, label: '不确定', description: '证据不足。', certainty: 'uncertain', evidence: []})), template: [{id: 'question', title: '问题', question: '所回应的问题。', claimIds: []}]};
  const original = (await h.write(db, draft(target.id, json(value), 'portrait-initial'))).resource, kept = await decision(db, original, 'keep');
  value.coverage = '新的覆盖范围。'; const input = draft(target.id, json(value), 'coverage'); input.expectedRevision = kept.revision; const changed = (await h.write(db, input)).resource;
  assert.deepEqual(changed.pendingFieldIds, ['$metadata']); const restored = await decision(db, changed, 'undo', null, ['$metadata']); assert.deepEqual(restored.content, kept.content);
  const reordered = structuredClone(content(kept)); array(object(reordered).claims).reverse(); const next = draft(target.id, json(reordered), 'order'); next.expectedRevision = restored.revision;
  const orderChanged = (await h.write(db, next)).resource; assert.deepEqual(orderChanged.pendingFieldIds, ['$order']); assert.deepEqual((await decision(db, orderChanged, 'undo', null, ['$order'])).pendingFieldIds, []);
});
