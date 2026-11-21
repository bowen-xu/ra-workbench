/** Both original paper_generation/tests.rs cases with the complete parser fixture. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {prepareSources} from '../../../../src/ai/paper-generation.mts';
import {Parser, attachment} from '../../docling/preparation/fixture.mts';
import {sqlInteger} from '../../sqlite-values.mts';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'paper-generation-original-')), db = await openFixtureConnection(':memory:'); await migrate(db);
  await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Paper','now','now')");
  const store = await AppStore.forTest(db, join(root, 'objects')); await attachment(store, 'paper', 'file', 'a'.repeat(64));
  const parser = new Parser(); parser.install(store);
  return {root, db, store, parser, close: async () => {await db.close(); await rm(root, {recursive: true, force: true});}};
}
test('both_stages_prepare_before_admission_and_reuse_the_same_parse', async t => {
  const f = await fixture(); t.after(() => f.close()); const files = ['file'], preparation = prepareSources(f.store, 'paper', files);
  const release = (async () => {await f.parser.waitStarted(); const db = await f.store.connection();
    try {assert.equal(sqlInteger((await db.raw.get('select count(*) as count from agent_conversations'))?.count), 0n);} finally {await db.close();}
    f.parser.release.add();})();
  await Promise.all([preparation, release]); await prepareSources(f.store, 'paper', files); assert.equal(f.parser.calls, 1);
});
test('parse_failure_does_not_create_a_conversation_or_run', async t => {
  const f = await fixture(); t.after(() => f.close()); f.parser.fail = true; f.parser.release.add();
  await assert.rejects(prepareSources(f.store, 'paper', ['file']), error => error instanceof Error && error.message.includes('file'));
  const db = await f.store.connection(); try {
    assert.equal(sqlInteger((await db.raw.get('select count(*) as count from agent_conversations'))?.count), 0n);
    assert.equal(sqlInteger((await db.raw.get('select count(*) as count from ai_runs'))?.count), 0n);
  } finally {await db.close();}
});
