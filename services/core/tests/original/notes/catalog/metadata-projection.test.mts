import {assert, test, openDatabase, migrateThrough, migrate, integer} from './helpers.mts';
import type {TestContext} from './helpers.mts';
import {snapshotWith} from '../../../../src/notes/catalog/metadata-projection.mts';
import {NotesError} from '../../../../src/notes/error.mts';
async function oldDatabase(context: TestContext) {
  const db = await openDatabase(); context.after(() => db.close()); await migrateThrough(db, 202);
  await db.exec(`insert into note_pages(id,title,status,created_at,updated_at) values('candidate','note','archived','2026-10-24T00:00:00Z','2026-10-24T00:00:00Z');
          insert into tags(id,name) values('tag','expectedtoken');
          insert into note_page_tags(page_id,tag_id) values('candidate','tag');`); await migrate(db); return db;
}
test('a_restore_between_preparation_and_snapshot_cannot_publish_partial_search', async context => {
  const db = await oldDatabase(context); let attempts = 0;
  const tx = await snapshotWith(db, 'active', async () => {attempts++; if (attempts === 1) await db.run("update note_pages set status='active' where id='candidate'", []);});
  try {assert.equal(attempts, 2); assert.equal(await integer(tx.connection, "select count(*) from note_catalog_metadata_search where note_catalog_metadata_search match 'expectedtoken'"), 1n); await tx.commit();}
  finally {await tx[Symbol.asyncDispose]();}
});
test('repeated_invalidations_are_bounded_and_never_claim_ready', async context => {
  const db = await oldDatabase(context); let attempts = 0;
  await assert.rejects(snapshotWith(db, 'archived', async () => {attempts++; await db.run("insert into note_catalog_metadata_pending(page_id) values('candidate')", []);}), (error: unknown) => error instanceof NotesError && error.kind === 'CatalogChanged'); assert.equal(attempts, 3);
});
