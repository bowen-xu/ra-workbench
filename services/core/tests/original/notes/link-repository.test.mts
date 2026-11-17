// Original core/notes/link_repository_tests.rs: three real SQLite regressions.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {createPageFrom} from '../../../src/notes/page-repository.mts';
import {upsertLinkFrom, listBacklinksFrom, listOutgoingFrom} from '../../../src/notes/link-repository.mts';
import {migratedConnection, count} from './document-save-fixture.mts';
async function fixture(context: TestContext) {
  const db = await migratedConnection(context);
  const page = async (title: string): Promise<string> => (await createPageFrom(db, {title, parentPageId: null, parentBlockPosition: null})).page.id;
  const source = await page('source'), target = await page('target'), other = await page('other');
  for (const id of [target, other]) await upsertLinkFrom(db, {sourcePageId: source, sourceBlockId: null,
    target: {kind: 'note_page', id, labelSnapshot: 'snapshot', quoteSnapshot: null}, relation: 'reference'});
  return {db, source, target, other};
}
test('backlink_read_repairs_only_orphan_sources_for_its_target', async context => {
  const {db, source, target, other} = await fixture(context);
  await db.exec('pragma foreign_keys = off'); await db.run("update note_links set source_page_id='missing' where source_page_id=?1", [source]); await db.exec('pragma foreign_keys = on');
  assert.deepEqual(await listBacklinksFrom(db, 'note_page', target), []);
  assert.equal(await count(db, 'select count(*) from note_links where target_id=?1', [other]), 1n);
  assert.deepEqual(await listBacklinksFrom(db, 'note_page', other), []); assert.deepEqual(await listBacklinksFrom(db, 'note_page', target), []);
});
test('backlink_read_preserves_inactive_sources_and_missing_destinations', async context => {
  const {db, source, target} = await fixture(context);
  for (const status of ['archived', 'trashed']) {
    await db.run('update note_pages set status=?2 where id=?1', [source, status]); assert.equal((await listBacklinksFrom(db, 'note_page', target)).length, 1);
  }
  await db.run('delete from note_pages where id=?1', [target]); const links = await listBacklinksFrom(db, 'note_page', target);
  assert.equal(links.length, 1); assert.equal(links[0]?.isBroken, true); assert.equal((await listOutgoingFrom(db, source)).length, 2);
});
test('failed_backlink_query_does_not_clear_relations', async context => {
  const {db, target} = await fixture(context);
  await db.exec("create trigger deny_backlink_cleanup before delete on note_links begin select raise(abort,'TEST_CLEANUP_DENIED'); end;");
  await db.exec('pragma foreign_keys = off'); await db.run("update note_links set source_page_id='missing'", []);
  await assert.rejects(listBacklinksFrom(db, 'note_page', target)); assert.equal(await count(db, 'select count(*) from note_links'), 2n);
});
