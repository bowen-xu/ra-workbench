// Original notes/hbs_title_tests.rs: four complete SQL/HBS/upgrade regressions.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {Connection} from '../../../src/storage/connection.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {NoteDocumentSerde} from '../../../src/notes/model.mts';
import {seed} from '../../../src/notes/hbs.mts';
import {createPageWithPaperIn} from '../../../src/notes/page-creation.mts';
import {loadDocumentFrom, loadDocumentValue} from '../../../src/notes/document-repository.mts';
import {read as readHbs} from '../../../src/hbs-storage/index.mts';
import {commit as commitHbs, preservationSave, preservationRead} from '../hbs-storage/test-sources.mts';
import {jsonField, jsonParse, jsonString, readText, type SqlRow} from '../../../src/notes/sql-values.mts';
import {migratedConnection, openDatabase, count} from './document-save-fixture.mts';
import {migrateThrough} from './hbs-title-fixture.mts';
function field(value: JsonValue, key: string): JsonValue {const result = jsonField(value, key); assert.ok(result !== undefined); return result;}
function version(point: JsonValue): bigint {const value = field(point, 'version'); assert.ok(typeof value === 'number' || typeof value === 'bigint'); return toI64(value);}
function commit(db: Connection, page: string, id: string, point: JsonValue, saved: JsonValue, baseline: JsonValue): Promise<JsonValue> {
  return commitHbs(db, 'note', page, {id, expectedVersion: version(point), saved, baseline});
}
test('title_body_join_rolls_back_retries_and_reopens_with_history_and_preservation', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'title-body-')), filename = path.join(directory, `${randomUUID()}.sqlite`); let db = await openDatabase(filename);
  context.after(async () => {if (db.open) await db.close(); await rm(directory, {recursive: true, force: true});}); await migrate(db);
  const page = '00000000-0000-4000-8000-000000000289';
  const document: JsonValue = {schemaVersion: 1n, pageId: page, title: 'Title', blocks: [{id: 'body', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'Accepted', styles: []}]}, children: []}]};
  const before = await seed(db, page, NoteDocumentSerde.decode(encodeCanonicalJsonValue(document)));
  const saved: JsonValue = {schemaVersion: 1n, pageId: page, title: 'TitleCandidate', blocks: []}, baseline: JsonValue = {schemaVersion: 1n, pageId: page, title: 'TitleAccepted', blocks: []};
  await db.exec("create trigger fail_title_baseline before update on hbs_note_baselines begin select raise(abort,'title rollback'); end;");
  await assert.rejects(commit(db, page, 'title-join', before, saved, baseline), /title rollback/u); assert.deepEqual(await readHbs(db, 'note', page), before);
  await db.exec('drop trigger fail_title_baseline'); const receipt = await commit(db, page, 'title-join', before, saved, baseline);
  assert.deepEqual(await commit(db, page, 'title-join', before, saved, baseline), receipt);
  const checkpoint: JsonValue = {format: 1n, kind: 'note', observed: field(receipt, 'snapshot'), content: saved, ancestor: saved, baselineAncestor: baseline, ordinary: []};
  await preservationSave(db, 'note', page, checkpoint); await db.close(); db = await openDatabase(filename); await migrate(db);
  assert.deepEqual(await readHbs(db, 'note', page), field(receipt, 'snapshot')); assert.deepEqual(await preservationRead(db, 'note', page), checkpoint);
  assert.equal(readText(await db.get('select title from note_pages where id=?1', [page]) as SqlRow, 'title'), 'TitleCandidate');
  const prior = await db.get('select document_json from note_revisions where page_id=?1 and page_revision=?2', [page, version(before)]) as SqlRow;
  assert.deepEqual(jsonParse(readText(prior, 'document_json')), document); await db.close();
});
test('old_body_only_documents_and_baselines_preserve_the_existing_title', async context => {
  const db = await migratedConnection(context), page = '00000000-0000-4000-8000-000000000290', document: JsonValue = {schemaVersion: 1n, pageId: page, blocks: []};
  const before = await seed(db, page, NoteDocumentSerde.decode(encodeCanonicalJsonValue(document)));
  await db.run('update hbs_note_baselines set baseline_json=?2 where page_id=?1', [page, jsonString(document)]);
  const old = await readHbs(db, 'note', page); assert.deepEqual(field(field(old, 'saved'), 'title'), field(field(before, 'saved'), 'title'));
  assert.deepEqual(field(field(old, 'baseline'), 'title'), field(field(before, 'saved'), 'title'));
  const result = await commit(db, page, 'legacy-body', old, document, document);
  assert.deepEqual(field(field(field(result, 'snapshot'), 'saved'), 'title'), field(field(before, 'saved'), 'title'));
});
test('title_204_upgrades_frozen_203_without_rewriting_and_reopens_an_empty_title', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'title-upgrade-')), filename = path.join(directory, `${randomUUID()}.sqlite`); let db = await openDatabase(filename);
  context.after(async () => {if (db.open) await db.close(); await rm(directory, {recursive: true, force: true});}); await migrateThrough(db, 203);
  await db.exec('BEGIN DEFERRED'); let page: string;
  try {
    page = await createPageWithPaperIn(db, {title: 'Old title', parentPageId: null, parentBlockPosition: null}, null, null);
    await db.run('insert into hbs_note_baselines(page_id,baseline_json) values(?1,?2)', [page, jsonString({schemaVersion: 1n, pageId: page, blocks: []})]); await db.exec('COMMIT');
  } catch (cause) {if (db.inTransaction) await db.exec('ROLLBACK'); throw cause;}
  const authority = async (db: Connection): Promise<string[]> => {
    const queries = ['select json_array(id,title,revision,created_at,updated_at) as value from note_pages where id=?1', 'select json_group_array(json_array(id,content_json,props_json)) as value from note_blocks where page_id=?1', 'select baseline_json as value from hbs_note_baselines where page_id=?1'];
    const result: string[] = []; for (const sql of queries) result.push(readText(await db.get(sql, [page]) as SqlRow, 'value')); return result;
  };
  const before = await authority(db); await migrate(db); assert.deepEqual(await authority(db), before);
  const point = await readHbs(db, 'note', page); assert.equal(field(field(point, 'saved'), 'title'), 'Old title');
  const empty: JsonValue = {schemaVersion: 1n, pageId: page, title: '', blocks: []}; await commit(db, page, 'empty-title', point, empty, empty);
  await db.close(); db = await openDatabase(filename); await migrate(db); const reopened = await readHbs(db, 'note', page);
  assert.deepEqual(field(reopened, 'saved'), empty); assert.deepEqual(field(reopened, 'baseline'), empty); assert.equal((await loadDocumentFrom(db, page)).page.title, '无标题'); await db.close();
});
test('title_projection_reads_deployed_metadata_and_does_not_mask_invalid_schema', async context => {
  const db = await openDatabase(); context.after(async () => {if (db.open) await db.close();}); await migrateThrough(db, 203);
  await db.run("insert into note_pages(id,title,position,created_at,updated_at) values('legacy-title','Original title',0,'now','now')", []);
  const before = db.totalChanges, loaded = await loadDocumentValue(db, 'legacy-title'); assert.equal(loaded.title, 'Original title'); assert.equal(db.totalChanges, before);
  assert.equal(await count(db, "select exists(select 1 from pragma_table_info('note_pages') where name='document_title')"), 0n);
  await migrate(db); assert.equal((await loadDocumentValue(db, 'legacy-title')).title, loaded.title);
  await db.run("update note_pages set document_title='' where id='legacy-title'", []); assert.equal((await loadDocumentValue(db, 'legacy-title')).title, '');
  await db.exec('pragma foreign_keys=off; drop table note_blocks;'); await assert.rejects(loadDocumentValue(db, 'legacy-title'));
});
