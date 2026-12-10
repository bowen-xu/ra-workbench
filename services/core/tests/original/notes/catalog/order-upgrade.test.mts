import {assert, test, fileDatabase, migrateThrough, migrate, insertSourceFixture, reading, text, query, commit} from './helpers.mts';
import {loadDocumentFrom} from '../../../../src/notes/document-repository.mts';
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
import {checkReady} from '../../../../src/notes/catalog/order-keys.mts';
import {noteReverseKey} from '@research-assistant/note-query';
import {projectionRuntimeFor} from '../../../../src/notes/catalog/text-projection.mts';
test('order_projection_upgrades_197_198_199_and_reopens_without_rewriting_documents', async context => {
  for (const deployed of [197, 198, 199]) {
    const file = await fileDatabase(context, `note-order-upgrade-${deployed}-`); let db = file.db; await migrateThrough(db, 197); await insertSourceFixture(db); const id = await reading(db, 'highlight', '原始摘录'), before = await loadDocumentFrom(db, id);
    for (const {version, sql} of LEGACY_MIGRATIONS) if (version > 197 && version <= deployed) await commit(db, async tx => {await tx.exec(sql); await tx.run("insert into schema_migrations(version,applied_at)values(?1,'now')", [BigInt(version)]);});
    await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); db = await file.reopen(); await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); assert.equal(await text(db, 'pragma integrity_check'), 'ok'); assert.deepEqual(await db.all('pragma foreign_key_check'), []);
  }
});

test('order_projection_232_upgrade_rebuilds_old_keys_before_publishing_the_new_version', async context => {
  const file = await fileDatabase(context, 'note-order-collation-upgrade-');
  let db = file.db;
  await migrateThrough(db, 232);
  const runtime = projectionRuntimeFor(db);
  await db.run("insert into note_pages(id,title,position,created_at,updated_at) values('legacy-page','章10',1,'2026-10-23T00:00:00Z','2026-10-23T00:00:01Z')");
  const canonicalBefore = await db.get("select title,updated_at from note_pages where id='legacy-page'") as Record<string, unknown>;
  assert.ok(canonicalBefore !== undefined);
  const stateBefore = await db.get('select collation_version,time_version from note_catalog_order_state where id=1') as Record<string, unknown>;
  assert.ok(stateBefore !== undefined);
  assert.equal(stateBefore.collation_version, 'icu4x-2.3.1/zh-CN/kn-primary/v1');
  await db.run("update note_page_catalog set catalog_title_key=?1,catalog_title_down=?2,catalog_category_key=?1,catalog_category_down=?2,catalog_source_key=?1,catalog_source_down=?2 where id='legacy-page'", [Buffer.from('legacy-key'), Buffer.from('legacy-down')]);
  const query = {category: 'all', view: 'recent', limit: 20n, cursor: null, search: null, sort: null} as const;
  await assert.rejects(checkReady(db, query, false, runtime.collation.collationVersion), /note_catalog_order_version/u);

  await migrate(db, runtime);
  const canonicalAfter = await db.get("select title,updated_at from note_pages where id='legacy-page'") as Record<string, unknown>;
  assert.ok(canonicalAfter !== undefined);
  assert.deepEqual(canonicalAfter, canonicalBefore);
  const stateAfter = await db.get('select collation_version,time_version from note_catalog_order_state where id=1') as Record<string, unknown>;
  assert.ok(stateAfter !== undefined);
  assert.equal(stateAfter.collation_version, runtime.collation.collationVersion);
  const projected = await db.get("select catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down from note_page_catalog where id='legacy-page'") as Record<string, unknown>;
  assert.ok(projected !== undefined);
  const titleKey = runtime.collation.sortKey('章10');
  assert.deepEqual(Buffer.from(projected.catalog_title_key as Uint8Array), Buffer.from(titleKey));
  assert.deepEqual(Buffer.from(projected.catalog_title_down as Uint8Array), Buffer.from(noteReverseKey(titleKey)));
  await checkReady(db, query, false, runtime.collation.collationVersion);
});
