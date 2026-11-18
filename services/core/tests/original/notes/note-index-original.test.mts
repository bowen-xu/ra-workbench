// Complete original note_index_tests.rs, c54f796. Real upgrade/reopen operations, not executed.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ReadingNoteDraft} from '../../../src/notes/model.mts';
import {listBacklinksFrom, listOutgoingFrom} from '../../../src/notes/link-repository.mts';
import {listFrom} from '../../../src/notes/literature-notes.mts';
import {createReadingNoteFrom, readingNoteFrom} from '../../../src/notes/reading-note-repository.mts';
import {updatePageFrom} from '../../../src/notes/page-repository.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {migrateThrough} from './catalog/helpers.mts';
import {openDatabase, insertPaperFixture} from './document-save-fixture.mts';
function draft(id: string, noteType: string, quote: string): ReadingNoteDraft {
  return {id, sourceAnchorId: null, noteType, body: '独立记录', color: null, itemId: 'paper-1', attachmentId: 'attachment-1', pageIndex: 0n, pageLabel: null, rects: [], quoteExact: quote, quotePrefix: null, quoteSuffix: null, selector: null};
}
test('note_index_origin_links_upgrade_and_reopen', async t => {
  const root = fileURLToPath(new URL('../../../../../.tmp/stages-3/original-notes/note-index/', import.meta.url)); await mkdir(root, {recursive: true});
  const dir = await mkdtemp(path.join(root, 'case-')), filename = path.join(dir, 'note-index.sqlite'); t.after(() => rm(dir, {recursive: true, force: true}));
  let db = await openDatabase(filename); t.after(async () => {if (db.open) await db.close();}); await migrateThrough(db, 187); await insertPaperFixture(db);
  const sticky = await createReadingNoteFrom(db, draft('sticky', 'page_note', '')); assert.deepEqual(await listOutgoingFrom(db, sticky.pageId), []);
  await migrate(db); assert.equal((await listOutgoingFrom(db, sticky.pageId)).length, 1);
  assert.equal((await listBacklinksFrom(db, 'paper', 'paper-1'))[0]?.sourcePageId, sticky.pageId);
  await createReadingNoteFrom(db, draft('highlight', 'highlight', '摘录')); assert.equal((await listFrom(db, 'paper-1')).length, 1);
  const favorite = await updatePageFrom(db, {pageId: sticky.pageId, title: null, isFavorite: true, projectIds: null, tagIds: null, expectedRevision: 0n}); assert.equal(favorite.updatedAt, sticky.updatedAt);
  const highlight = await readingNoteFrom(db, 'highlight'); await assert.rejects(updatePageFrom(db, {pageId: highlight.pageId, title: null, isFavorite: true, projectIds: null, tagIds: null, expectedRevision: 0n}));
  await db.close(); db = await openDatabase(filename); await migrate(db); assert.equal((await listOutgoingFrom(db, sticky.pageId)).length, 1); assert.equal((await readingNoteFrom(db, 'sticky')).body, '独立记录');
  await db.run("delete from bibliographic_items where id='paper-1'", []); assert.equal((await readingNoteFrom(db, 'sticky')).status, 'active'); assert.equal((await listOutgoingFrom(db, sticky.pageId))[0]?.isBroken, true); await db.close();
});
