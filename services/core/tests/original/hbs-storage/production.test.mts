// Original hbs_storage/production_tests.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentSerde, type NoteDocument} from '../../../src/notes/model.mts';
import {seed as seedNote, synchronizeNavigationIfSettled} from '../../../src/notes/hbs.mts';
import {read as readPageState} from '../../../src/notes/text-change-set.mts';
import {deferredTransaction} from '../../../src/notes/transaction.mts';
import * as structured from '../../../src/structured-resources/index.mts'; import {read, parse} from '../../../src/hbs-storage/index.mts';
import {commit, seed, write, review, preservationSave, preservationRead} from './test-sources.mts';
import {database, note, request, at, object, array, count, value} from './fixture.mts'; import {body} from './kernel/fixture.mts';
test('structured_agent_repair_draft_cannot_be_overwritten_but_recovery_can_be_preserved', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seed(db, 'synthetic-paper', body());
  const staged = await write(db, {resourceId: id, expectedRevision: at(before, 'version') as bigint, content: '{invalid Agent draft', requestId: 'stage-invalid', conversationId: 'agent', expectedDraftRevision: null, sourceSnapshotId: null, submissionId: null, editorKind: 'agent'}); assert.equal(staged.status, 'invalid');
  await assert.rejects(commit(db, 'structured', id, request('do-not-overwrite-draft', at(before, 'version') as bigint, at(before, 'saved'), at(before, 'saved'))), /^Error: MODEL_DRAFT_PENDING/);
  assert.deepEqual(await read(db, 'structured', id), before); assert.equal(await value(db, 'select content from structured_resource_drafts where resource_id=?1', [id]), '{invalid Agent draft'); assert.equal(await count(db, "select count(*) from hbs_commit_receipts where request_id='do-not-overwrite-draft'"), 0n);
  const checkpoint = {format: 1n, kind: 'structured', observed: before, content: at(before, 'saved'), ancestor: at(before, 'saved'), baselineAncestor: at(before, 'baseline'), ordinary: []}; await preservationSave(db, 'structured', id, checkpoint); assert.deepEqual(await preservationRead(db, 'structured', id), checkpoint);
});
test('structured_hbs_save_cancels_changed_verification_and_keep_does_not_verify', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seed(db, 'synthetic-paper', body());
  const verified = await review(db, {resourceId: id, expectedRevision: at(before, 'version') as bigint, requestId: 'verify', action: 'verify', scope: null, fieldIds: ['research_question']}); assert.ok(verified.reviewedFieldIds.includes('research_question'));
  const saved = structuredClone(at(before, 'saved')); array(at(saved, 'fields'))[0] = {field: 'research_question', status: 'filled', statements: [{id: 'q', text: 'edited candidate', epistemicRole: 'uncertain', evidenceItemIds: []}]};
  const result = await commit(db, 'structured', id, request('save', verified.revision, saved, at(before, 'baseline'))), resource = await structured.get(db, id);
  assert.ok(!resource.reviewedFieldIds.includes('research_question')); assert.ok(resource.pendingFieldIds.includes('research_question'));
  const protectedRaw = await value(db, 'select protected_fields_json from structured_resources where id=?1', [id]); assert.equal(typeof protectedRaw, 'string'); assert.ok(array(parse(protectedRaw as string)).includes('research_question'));
  const kept = await commit(db, 'structured', id, request('keep', at(result, 'snapshot', 'version') as bigint, saved, saved)); assert.deepEqual(at(kept, 'snapshot', 'saved'), at(kept, 'snapshot', 'baseline'));
  assert.deepEqual((await structured.get(db, id)).reviewedFieldIds, []); assert.equal(await value(db, 'select protected_fields_json from structured_resources where id=?1', [id]), '[]');
});
test('inactive_note_cannot_use_a_baseline_only_write_to_bypass_lifecycle', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const id = '00000000-0000-4000-8000-000000000186', before = await seedNote(db, id, readShape(NoteDocumentSerde.shape, note()) as NoteDocument);
  await db.run("update note_pages set status='trashed',trashed_at='now' where id=?1", [id]); await assert.rejects(commit(db, 'note', id, request('inactive', at(before, 'version') as bigint, at(before, 'saved'), at(before, 'baseline'))), /^Error: MODEL_RESOURCE_INACTIVE/); assert.deepEqual(await read(db, 'note', id), before);
});
test('navigation_never_accepts_an_outstanding_hbs_body_candidate', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const id = '00000000-0000-4000-8000-000000000186', initial = await seedNote(db, id, readShape(NoteDocumentSerde.shape, note()) as NoteDocument), candidate = structuredClone(at(initial, 'saved'));
  object(at(candidate, 'blocks', 0, 'content', 'items', 0)).text = 'unreviewed body'; const pending = at(await commit(db, 'note', id, request('generate-body', at(initial, 'version') as bigint, candidate, at(initial, 'baseline'))), 'snapshot');
  let before = await readPageState(db, id); const after = structuredClone(before), block = after.document.blocks[0]; assert.ok(block); object(block.props).navigation = 'changed';
  await deferredTransaction(db, tx => synchronizeNavigationIfSettled(tx, before, after)); assert.deepEqual(at(await read(db, 'note', id), 'baseline'), at(initial, 'baseline'));
  await commit(db, 'note', id, request('keep-body', at(pending, 'version') as bigint, at(pending, 'saved'), at(pending, 'saved'))); before = await readPageState(db, id);
  await deferredTransaction(db, tx => synchronizeNavigationIfSettled(tx, before, after)); const expected = {...after.document, title: after.title}; assert.deepEqual(at(await read(db, 'note', id), 'baseline'), writeShape(NoteDocumentSerde.shape, expected));
});
