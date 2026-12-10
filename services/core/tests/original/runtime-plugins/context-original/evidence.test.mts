/** Retained original reading_evidence/tests.rs explicit evidence read cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {explicitEvidence, ExplicitEvidenceError} from '../../../../src/ai/structured-resource-validation.mts';
import {evidenceResources, snapshotDatabase, rejected} from './fixture.mts';
test('exact_optional_hash_and_ordered_rows_keep_missing_attachment_and_i64_semantics', async () => {
  await using f = await evidenceResources(); const r = f.resources, db = await snapshotDatabase(); try {
    assert.equal(await r.snapshotHash(db, 'snapshot', 'paper'), 'original-hash'); assert.equal(await r.snapshotHash(db, 'snapshot', 'other'), null); assert.equal(await r.snapshotHash(db, ' snapshot', 'paper'), null); assert.deepEqual(await r.snapshotEvidenceRows(db, 'absent'), []);
    assert.deepEqual(await r.snapshotEvidenceRows(db, 'snapshot'), [['a','present','frozen-a',-2n,'Original exact text','current-sha'],['b','missing','frozen-b',0n,'{"b":2}','']]);
    const bundle = await explicitEvidence(r, db, 'paper', 'snapshot'); assert.equal(bundle.items[0]?.currentAnchorStatus, 'stale'); assert.equal(bundle.items[1]?.currentAnchorStatus, 'missing'); assert.equal(bundle.items[0]?.quoteExact, 'Original exact text');
    const error = await rejected(explicitEvidence(r, db, 'other', 'snapshot')); assert.ok(error instanceof ExplicitEvidenceError); assert.equal(error.message, '冻结来源不存在或属于其他文献'); assert.equal(error.data, null);
  } finally {await db.close();}
});
test('actual_bad_later_row_refuses_whole_result_with_safe_data_cause', async () => {
  await using f = await evidenceResources(); const r = f.resources, db = await snapshotDatabase(); try {
    await db.run("update paper_context_items set page_index='bad integer' where context_item_id='b'"); const error = await rejected(explicitEvidence(r, db, 'paper', 'snapshot')); assert.ok(error instanceof ExplicitEvidenceError); assert.equal(error.message, '无法读取冻结原文');
    const cause = error.data; assert.ok(cause); assert.equal(cause.resourceId, 'literature.reading-evidence.snapshot-rows'); assert.equal(cause.packageKey, r.packageKey()); assert.notEqual(cause.safeCause, '');
  } finally {await db.close();}
});
test('actual_bad_hash_preserves_original_read_failure_instead_of_missing_source', async () => {
  await using f = await evidenceResources(); const db = await snapshotDatabase(); try {await db.run("update paper_context_snapshots set context_hash=x'00'"); const error = await rejected(explicitEvidence(f.resources, db, 'paper', 'snapshot')); assert.ok(error instanceof ExplicitEvidenceError); assert.equal(error.message, '无法读取冻结来源'); assert.equal(error.data?.resourceId, 'literature.reading-evidence.snapshot-hash');} finally {await db.close();}
});
