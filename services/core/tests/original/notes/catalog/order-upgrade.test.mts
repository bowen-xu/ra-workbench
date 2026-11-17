import {assert, test, fileDatabase, migrateThrough, migrate, insertPaperFixture, reading, text, query, commit} from './helpers.mts';
import {loadDocumentFrom} from '../../../../src/notes/document-repository.mts';
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
test('order_projection_upgrades_197_198_199_and_reopens_without_rewriting_documents', async context => {
  for (const deployed of [197, 198, 199]) {
    const file = await fileDatabase(context, `note-order-upgrade-${deployed}-`); let db = file.db; await migrateThrough(db, 197); await insertPaperFixture(db); const id = await reading(db, 'highlight', '原始摘录'), before = await loadDocumentFrom(db, id);
    for (const {version, sql} of LEGACY_MIGRATIONS) if (version > 197 && version <= deployed) await commit(db, async tx => {await tx.exec(sql); await tx.run("insert into schema_migrations(version,applied_at)values(?1,'now')", [BigInt(version)]);});
    await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); db = await file.reopen(); await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); assert.equal(await text(db, 'pragma integrity_check'), 'ok'); assert.deepEqual(await db.all('pragma foreign_key_check'), []);
  }
});
