import {sqlInteger} from '../../sqlite-values.mts';
/** All seven original literature_context/tests.rs snapshot/rollback cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BoundaryFailure} from '../../../../src/hbs-storage/boundary.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {contextResources, contextDatabase, projection, insert, rejected, scalar} from './fixture.mts';
function boundary(value: unknown): BoundaryFailure<AiError> {assert.ok(value instanceof BoundaryFailure); return value;}
test('resolves_every_requested_attachment_before_parse_and_preserves_raw_witness', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    await db.exec('pragma ignore_check_constraints=on;'); await db.run("update docling_parse_runs set json_content='{'"); const error = boundary(await rejected(r.captureBuild(db, 'paper', ['attachment', 'missing']))); assert.equal(error.failure.error.message, '来源 PDF 不属于当前文献');
    await db.exec('pragma ignore_check_constraints=off;'); await db.run("update docling_parse_runs set json_content=' {\"texts\": []} '"); const first = await r.captureBuild(db, 'paper', []); await db.run("update docling_parse_runs set json_content='{\"texts\": []}'");
    const second = await r.captureBuild(db, 'paper', []); assert.deepEqual(first.input, second.input); assert.notDeepEqual(first.witness, second.witness); assert.equal((await r.captureBuild(db, 'paper', ['attachment', 'attachment'])).input.attachments.length, 2);
  } finally {await db.close();}
});
test('only_missing_latest_parse_consults_stale_facts', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    assert.equal((await r.captureBuild(db, 'paper', [])).input.attachments[0]?.hasStaleParse, false); await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at)values(?1,'old.pdf','application/pdf',1,'now')", ['b'.repeat(64)]);
    await db.run('update docling_parse_runs set content_sha256=?1', ['b'.repeat(64)]); const stale = await r.captureBuild(db, 'paper', []); assert.equal(stale.input.attachments[0]?.parse, null); assert.equal(stale.input.attachments[0]?.hasStaleParse, true);
  } finally {await db.close();}
});
test('per_row_json_failure_precedes_later_sql_codec_failure_and_i64_is_not_narrowed', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    const p = projection(); await insert(r, db, p); await db.run("update paper_context_items set regions_json='[\"bad\"]' where context_item_id='one'"); await db.run("update paper_context_items set raw_ref=x'00' where context_item_id='two'");
    const first = boundary(await rejected(r.loadSnapshot(db, p.snapshotId))); assert.equal(first.failure.error.kind, 'TemporaryUnavailable'); assert.equal(first.failure.cause.kind, 'original');
    await db.run("update paper_context_items set regions_json='[]' where context_item_id='one'"); assert.equal(boundary(await rejected(r.loadSnapshot(db, p.snapshotId))).failure.cause.kind, 'sourceData');
    await db.run("update paper_context_items set raw_ref='fixed',page_index=4294967296"); assert.ok((await r.loadSnapshot(db, p.snapshotId)).items.every(item => item.pageIndex === null));
  } finally {await db.close();}
});
test('snapshot_witness_rejects_changed_raw_bytes_before_writes_and_same_hash_reuses_actual_id', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    const p = projection(), snapshot = await insert(r, db, p), capture = await r.captureSnapshot(db, p); let before = await db.totalChanges;
    assert.deepEqual(await r.applySnapshot(db, 'paper', p, capture, p.contextHash), snapshot); assert.equal(await db.totalChanges, before);
    await db.run("update paper_context_items set regions_json='[ ]' where context_item_id='one'"); before = await db.totalChanges; await assert.rejects(r.applySnapshot(db, 'paper', p, capture, p.contextHash)); assert.equal(await db.totalChanges, before);
  } finally {await db.close();}
});
test('protected_corrupt_snapshot_is_never_deleted', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    const p = projection(); await insert(r, db, p); await db.run("insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,created_at,updated_at)values('failed','paper',?1,'failed','fixture-generation','fixture-v1','v1','now','now')", [p.snapshotId]);
    const captured = await r.captureSnapshot(db, p), before = await db.totalChanges; const error = boundary(await rejected(r.applySnapshot(db, 'paper', p, captured, 'different-digest')));
    assert.equal(error.failure.error.message, '已引用的论文快照校验失败，请重新解析当前 PDF 后重试'); assert.equal(await db.totalChanges, before); assert.deepEqual(await r.loadSnapshot(db, p.snapshotId), captured.existing);
  } finally {await db.close();}
});
test('delete_commits_before_separate_failed_insertion_and_reports_committed_partial_work', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    const p = projection(); await insert(r, db, p); const capture = await r.captureSnapshot(db, p); await db.exec("create trigger fail_context_insert before insert on paper_context_snapshots begin select raise(abort,'PRIVATE_DRIVER_TEXT');end;");
    const error = boundary(await rejected(r.applySnapshot(db, 'paper', p, capture, 'different-digest'))); assert.equal(error.outcome, 'committed'); assert.equal(error.failure.cause.kind, 'sourceData'); assert.equal(db.inTransaction, false);
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from paper_context_snapshots')), 0n); assert.equal(sqlInteger(await scalar(db, 'select count(*) from paper_context_items')), 0n);
  } finally {await db.close();}
});
test('first_insert_failure_rolls_back_header_and_attachments', async () => {
  await using f = await contextResources(); const r = f.resources, db = await contextDatabase(); try {
    const p = projection(), capture = await r.captureSnapshot(db, p); await db.exec("create trigger fail_context_item before insert on paper_context_items begin select raise(abort,'PRIVATE_DRIVER_TEXT');end;");
    const error = boundary(await rejected(r.applySnapshot(db, 'paper', p, capture, null))); assert.equal(error.outcome, 'rolledBack'); assert.equal(db.inTransaction, false);
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from paper_context_snapshots')), 0n); assert.equal(sqlInteger(await scalar(db, 'select count(*) from paper_context_attachments')), 0n);
  } finally {await db.close();}
});
