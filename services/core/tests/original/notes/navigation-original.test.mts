// Complete original notes/navigation_tests.rs, c54f796. Source transfer; not executed.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import type {Connection} from '../../../src/storage/connection.mts';
import type {NoteDocumentBlock} from '../../../src/notes/model.mts';
import {createPageFrom, updatePageFrom} from '../../../src/notes/page-repository.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../src/notes/document-repository.mts';
import {listFrom, reorderFrom} from '../../../src/notes/favorites.mts';
import {commitFrom, type NavigationCommit} from '../../../src/notes/navigation.mts';
import {migrate, migrateThrough} from './catalog/helpers.mts';
import {migratedConnection, openDatabase} from './document-save-fixture.mts';
function page(db: Connection, title: string) {return createPageFrom(db, {title, parentPageId: null, parentBlockPosition: null});}
async function favorite(db: Connection, id: string): Promise<void> {
  const before = await loadDocumentFrom(db, id); await updatePageFrom(db, {pageId: id, expectedRevision: before.page.revision, title: null, isFavorite: true, projectIds: null, tagIds: null});
}
test('favorite_order_upgrades_188_reopens_and_rejects_stale_reorders_without_touching_edit_times', async t => {
  const root = fileURLToPath(new URL('../../../../../.tmp/stages-3/original-notes/navigation/', import.meta.url)); await mkdir(root, {recursive: true});
  const directory = await mkdtemp(path.join(root, 'case-')); t.after(() => rm(directory, {recursive: true, force: true})); const filename = path.join(directory, 'favorite-order.sqlite');
  let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();}); await migrateThrough(db, 188);
  const a = await page(db, 'a'), b = await page(db, 'b'); await favorite(db, a.page.id); await favorite(db, b.page.id);
  await db.run("update note_pages set updated_at='2026-10-20T00:00:00Z' where id=?1", [a.page.id]); await db.run("update note_pages set updated_at='2026-10-21T00:00:00Z' where id=?1", [b.page.id]);
  await migrate(db); assert.deepEqual(await listFrom(db), [b.page.id, a.page.id]); const c = await page(db, 'c'); await favorite(db, c.page.id);
  const before = await listFrom(db); assert.equal(before[0], c.page.id); const desired = [a.page.id, c.page.id, b.page.id];
  await reorderFrom(db, {expectedPageIds: [...before], pageIds: [...desired]}); await assert.rejects(reorderFrom(db, {expectedPageIds: before, pageIds: [...desired]}));
  assert.equal((await loadDocumentFrom(db, a.page.id)).page.updatedAt, '2026-10-20T00:00:00Z'); await db.close(); db = await openDatabase(filename); await migrate(db); assert.deepEqual(await listFrom(db), desired); await db.close();
});
test('navigation_rolls_back_all_bodies_and_favorites_when_a_later_cas_fails', async t => {
  const db = await migratedConnection(t); let a = await page(db, 'a'); const b = await page(db, 'b'), target = await page(db, 'target');
  const link: NoteDocumentBlock = {id: 'stable-link', type: 'researchObjectReference', props: {}, children: [], content: {kind: 'reference', targetKind: 'note_page', targetId: target.page.id, labelSnapshot: 'target', quoteSnapshot: ''}};
  a = await saveDocumentFrom(db, {document: {...a.document, blocks: [structuredClone(link)]}, expectedRevision: 0n, saveReason: 'structure'});
  function request(expected: bigint): NavigationCommit {return {documents: [
    {document: {...structuredClone(a.document), blocks: []}, expectedRevision: a.page.revision, saveReason: 'structure'},
    {document: {...structuredClone(b.document), blocks: [structuredClone(link)]}, expectedRevision: expected, saveReason: 'structure'}
  ], expectedFavoriteIds: [], favoriteIds: [target.page.id]};}
  await assert.rejects(commitFrom(db, request(99n))); assert.equal((await loadDocumentFrom(db, a.page.id)).document.blocks[0]?.id, 'stable-link'); assert.deepEqual(await listFrom(db), []);
  const result = await commitFrom(db, request(0n)), source = result.find(value => value.page.id === a.page.id); assert.ok(source); assert.deepEqual(source.document.blocks, []);
  assert.equal((await loadDocumentFrom(db, b.page.id)).document.blocks[0]?.id, 'stable-link'); assert.deepEqual(await listFrom(db), [target.page.id]);
});
