// Original revision_assets.rs four inline regressions. Uses actual migrated SQL and object references.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../../src/storage/connection.mts';
import {migrateWithRecoverySources} from '../../../src/storage/migration-execution.mts';
import type {NoteDocument} from '../../../src/notes/model.mts';
import {NoteDocumentSerde} from '../../../src/notes/model.mts';
import {backfillRevisionAssetsBatch, revisionAssetBackfillStatus, pruneRevisionsAt} from '../../../src/notes/revision-assets.mts';
async function database(ctx: TestContext): Promise<Connection> {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'mixed'); ctx.after(() => db.close());
  await migrateWithRecoverySources(db, {}); return db;
}
function assetDocument(pageId: string, assetId: string): NoteDocument {
  return {title: null, schemaVersion: 1n, pageId, blocks: [{id: 'asset-block', type: 'image', props: {},
    content: {kind: 'asset', assetId, displayName: 'figure.png', mimeType: 'image/png', caption: ''}, children: []}]};
}
const serialize = (document: NoteDocument): string => new TextDecoder().decode(NoteDocumentSerde.encode(document));
test('backfills_revision_asset_references_before_gc_is_enabled', async ctx => {
  const db = await database(ctx), assetId = 'a'.repeat(64);
  await db.run(`insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)
             values (?1, ?2, 'image/png', 1, 'now')`, [assetId, `aa/aa/${assetId}`]);
  await db.run(`insert into note_pages (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)
             values ('page', 'Page', 0, 'active', 0, 1, 1, 'now', 'now')`);
  await db.run(`insert into note_revisions (id, page_id, page_revision, schema_version, document_json, reason, created_at)
             values ('revision', 'page', 0, 1, ?1, 'manual', 'now')`, [serialize(assetDocument('page', assetId))]);
  assert.deepEqual(await backfillRevisionAssetsBatch(db), {kind: 'pending', processed: 1n});
  assert.deepEqual(await backfillRevisionAssetsBatch(db), {kind: 'complete'});
  const count = await db.get("select count(*) as value from note_revision_assets where revision_id = 'revision' and content_sha256 = ?1", [assetId]);
  assert.equal(BigInt(count?.value as number | bigint), 1n); assert.equal(await revisionAssetBackfillStatus(db), 'complete');
});
test('invalid_revision_blocks_gc_fail_closed', async ctx => {
  const db = await database(ctx);
  await db.run(`insert into note_pages (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)
             values ('page', 'Page', 0, 'active', 0, 1, 1, 'now', 'now')`);
  await db.run(`insert into note_revisions (id, page_id, page_revision, schema_version, document_json, reason, created_at)
             values ('revision', 'page', 0, 1, '{"broken":true}', 'manual', 'now')`);
  assert.deepEqual(await backfillRevisionAssetsBatch(db), {kind: 'blocked', errorCode: 'revision_document_invalid_json'});
  assert.equal(await revisionAssetBackfillStatus(db), 'blocked');
});
test('prunes_unpinned_revisions_using_confirmed_retention_windows', async ctx => {
  const db = await database(ctx);
  await db.run(`insert into note_pages (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)
             values ('page', 'Page', 0, 'active', 0, 1, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
  const cases = [['old-autosave', 1n, 'autosave', '2026-01-16T23:59:59Z', 0n], ['kept-autosave', 2n, 'autosave', '2026-01-17T00:00:00Z', 0n],
    ['old-important', 3n, 'manual', '2025-12-31T23:59:59Z', 0n], ['kept-important', 4n, 'restore', '2026-01-01T00:00:00Z', 0n],
    ['pinned-old', 5n, 'autosave', '2020-01-01T00:00:00Z', 1n]] as const;
  for (const [id, revision, reason, createdAt, pinned] of cases) await db.run(`insert into note_revisions
                 (id, page_id, page_revision, schema_version, document_json, reason, created_at, is_pinned)
                 values (?1, 'page', ?2, 1, ?3, ?4, ?5, ?6)`, [id, revision, serialize(assetDocument('page', 'a'.repeat(64))), reason, createdAt, pinned]);
  assert.equal(await pruneRevisionsAt(db, '2026-01-31T00:00:00Z'), 2n);
  assert.deepEqual((await db.all('select id from note_revisions order by id')).map(row => row.id), ['kept-autosave', 'kept-important', 'pinned-old']);
});
test('pruning_the_last_history_reference_schedules_a_thirty_day_candidate', async ctx => {
  const db = await database(ctx), assetId = 'b'.repeat(64);
  await db.run(`insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)
             values (?1, ?2, 'image/png', 8, '2025-01-01T00:00:00Z')`, [assetId, `bb/bb/${assetId}`]);
  await db.run(`insert into note_pages (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)
             values ('page', 'Page', 0, 'active', 0, 1, 1, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')`);
  await db.run(`insert into note_revisions
             (id, page_id, page_revision, schema_version, document_json, reason, created_at)
             values ('revision', 'page', 0, 1, ?1, 'manual', '2025-01-01T00:00:00Z')`, [serialize(assetDocument('page', assetId))]);
  await db.run("insert into note_revision_assets (revision_id, content_sha256) values ('revision', ?1)", [assetId]);
  assert.equal(await pruneRevisionsAt(db, '2026-01-01T00:00:00Z'), 1n);
  const candidate = await db.get(`select reason, julianday(not_before) - julianday(unreferenced_since) as grace_days
             from content_object_gc_candidates where content_sha256 = ?1`, [assetId]);
  assert.equal(candidate?.reason, 'revision_pruned'); assert.ok(Math.abs(Number(candidate?.grace_days) - 30) < 0.001);
});
