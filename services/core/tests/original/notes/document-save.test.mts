// Original document_repository/save/tests.rs: seven complete transaction regressions.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {Connection} from '../../../src/storage/connection.mts';
import type {NoteDocument, NoteDocumentSaveRequest, NoteDocumentSnapshot} from '../../../src/notes/model.mts';
import {NotesError} from '../../../src/notes/error.mts';
import {createPageFrom} from '../../../src/notes/page-repository.mts';
import {loadDocumentFrom, saveDocumentFrom, saveDocumentIn} from '../../../src/notes/document-repository.mts';
import {storeBaseline} from '../../../src/notes/hbs.mts';
import {commit as commitHbs} from '../../../src/hbs-storage/test-sources.mts';
import {jsonField, jsonParse, readText, type SqlRow} from '../../../src/notes/sql-values.mts';
import {migratedConnection, insertPaperFixture, documentValue, count} from './document-save-fixture.mts';

async function fixture(context: TestContext): Promise<readonly [Connection, NoteDocumentSaveRequest]> {
  const db = await migratedConnection(context); await insertPaperFixture(db);
  const parent = await createPageFrom(db, {title: 'Atomic note', parentPageId: null, parentBlockPosition: null});
  await createPageFrom(db, {title: 'Child evidence', parentPageId: parent.page.id, parentBlockPosition: null});
  const before = await loadDocumentFrom(db, parent.page.id);
  const document: NoteDocument = {...before.document, blocks: [...before.document.blocks,
    {id: 'paragraph', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'Original', styles: []}, {type: 'mention', targetKind: 'paper', targetId: 'paper-1', labelSnapshot: 'Evidence'}]}, children: []},
    {id: 'asset', type: 'image', props: {}, content: {kind: 'asset', assetId: 'a'.repeat(64), displayName: 'Evidence', mimeType: 'application/pdf', caption: 'Source'}, children: []},
  ]};
  const saved = await saveDocumentFrom(db, {document, expectedRevision: before.page.revision, saveReason: 'manual'});
  await db.run("update note_index_state set state='ready' where id=1", []);
  const changed: NoteDocument = {...saved.document, blocks: saved.document.blocks.filter(block => block.id === 'paragraph').map(block => ({...block, content: {kind: 'inline', items: [{type: 'text', text: 'Revised', styles: []}]}}))};
  return [db, {document: changed, expectedRevision: saved.page.revision, saveReason: 'manual'}];
}
// Every original selected column participates in the rollback observation. Raw
// SQLite values preserve NULL, INTEGER, TEXT and BLOB distinctions without a mock.
async function state(db: Connection): Promise<unknown[][][]> {
  const result: unknown[][][] = [];
  for (const sql of [
    'select id,parent_page_id,title,position,revision,status,trashed_at,updated_at from note_pages order by id',
    'select id,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,status,trashed_at,updated_at from note_blocks order by id',
    'select id,page_id,page_revision,document_json,reason from note_revisions order by id',
    'select id,source_page_id,source_block_id,target_kind,target_id,target_snapshot_json from note_links order by id',
    'select block_id,content_sha256 from note_block_assets order by block_id,content_sha256',
    'select revision_id,content_sha256 from note_revision_assets order by revision_id,content_sha256',
    'select id,state from note_index_state order by id',
  ]) result.push((await db.all(sql, []) as SqlRow[]).map(row => Object.values(row)));
  return result;
}
test('outer_abort_rolls_back_body_children_links_assets_history_and_index', async context => {
  const [db, request] = await fixture(context), original = await state(db);
  await db.exec('BEGIN DEFERRED');
  try {
    const saved = await saveDocumentIn(db, request); assert.equal(saved.document.blocks.length, 1); assert.notDeepEqual(await state(db), original);
    assert.equal(await count(db, "select count(*) from note_pages where status='trashed'"), 1n);
    await assert.rejects(db.run('insert into note_pages(id) values(null)', []));
  } finally {await db.exec('ROLLBACK');}
  assert.deepEqual(await state(db), original);
});
test('late_save_failure_rolls_back_every_dependency', async context => {
  const [db, request] = await fixture(context), original = await state(db);
  await db.exec("create temp trigger fail_note_index before update on note_index_state begin select raise(abort, 'synthetic late failure'); end;");
  await assert.rejects(saveDocumentFrom(db, request)); assert.deepEqual(await state(db), original); assert.equal(db.inTransaction, false);
});
test('saved_snapshot_and_history_belong_to_the_same_transaction', async context => {
  const [db, request] = await fixture(context), before = await loadDocumentFrom(db, request.document.pageId); let saved: NoteDocumentSnapshot;
  await db.exec('BEGIN DEFERRED');
  try {
    saved = await saveDocumentIn(db, request); assert.equal(saved.page.revision, before.page.revision + 1n);
    const history = await db.get('select document_json from note_revisions where page_id=?1 and page_revision=?2', [before.page.id, before.page.revision]) as SqlRow;
    assert.deepEqual(jsonParse(readText(history, 'document_json')), documentValue(before.document));
    assert.equal(await count(db, 'select count(*) from note_revision_assets a join note_revisions r on r.id=a.revision_id where r.page_id=?1 and r.page_revision=?2', [before.page.id, before.page.revision]), 1n);
    await db.exec('COMMIT');
  } catch (cause) {if (db.inTransaction) await db.exec('ROLLBACK'); throw cause;}
  assert.deepEqual(saved, await loadDocumentFrom(db, saved.page.id));
});
test('stale_revision_refuses_composed_save_without_changing_the_note', async context => {
  const [db, request] = await fixture(context), stale = {...request, expectedRevision: request.expectedRevision - 1n}, original = await state(db);
  await db.exec('BEGIN DEFERRED');
  try {await assert.rejects(saveDocumentIn(db, stale), (error: unknown) => error instanceof NotesError && error.kind === 'RevisionConflict');}
  finally {await db.exec('ROLLBACK');}
  assert.deepEqual(await state(db), original);
});
async function repeatedLinkFixture(context: TestContext, reference: boolean): Promise<readonly [Connection, NoteDocumentSnapshot]> {
  const db = await migratedConnection(context); await insertPaperFixture(db);
  const page = await createPageFrom(db, {title: 'Repeated references', parentPageId: null, parentBlockPosition: null});
  const document: NoteDocument = {...page.document, blocks: ['remove-first', 'remove-second', 'keep-reference'].map(id => ({id,
    type: reference ? 'researchObjectReference' : 'paragraph', props: {}, children: [],
    content: reference ? {kind: 'reference', targetKind: 'paper', targetId: 'paper-1', labelSnapshot: 'Paper', quoteSnapshot: 'Evidence'}
      : {kind: 'inline', items: [{type: 'mention', targetKind: 'paper', targetId: 'paper-1', labelSnapshot: 'Paper'}]},
  }))};
  return [db, await saveDocumentFrom(db, {document, expectedRevision: page.page.revision, saveReason: 'manual'})];
}
test('hbs_reset_removes_repeated_references_without_identity_collision', async context => {
  const [db, saved] = await repeatedLinkFixture(context, true); await storeBaseline(db, saved.page.id, saved.document);
  const kept = await db.get("select id,created_at from note_links where source_block_id='keep-reference'", []) as SqlRow;
  const initial: NoteDocument = {...saved.document, blocks: saved.document.blocks.filter(block => block.id === 'keep-reference')}, document = documentValue(initial);
  const receipt = await commitHbs(db, 'note', saved.page.id, {id: 'reset-repeated-links', expectedVersion: saved.page.revision, saved: document, baseline: document});
  assert.equal(jsonField(receipt, 'type'), 'receipt'); const snapshot = jsonField(receipt, 'snapshot'); assert.ok(snapshot !== undefined);
  assert.deepEqual(jsonField(snapshot, 'saved'), document); assert.deepEqual(jsonField(snapshot, 'baseline'), document);
  assert.equal(await count(db, 'select count(*) from note_links where source_page_id=?1', [saved.page.id]), 1n);
  const after = await db.get("select id,created_at from note_links where source_block_id='keep-reference'", []) as SqlRow;
  assert.deepEqual([readText(after, 'id'), readText(after, 'created_at')], [readText(kept, 'id'), readText(kept, 'created_at')]);
});
test('removing_mentions_preserves_page_level_links_and_retained_link_metadata', async context => {
  const [db, saved] = await repeatedLinkFixture(context, false);
  await db.run(`insert into note_links(id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at) values('page-link',?1,'paper','paper-1','mention','{"labelSnapshot":"Page relationship","custom":true}','original-time')`, [saved.page.id]);
  await db.run("update note_links set target_snapshot_json=json_set(target_snapshot_json,'$.custom',true) where source_block_id='keep-reference'", []);
  const document: NoteDocument = {...saved.document, blocks: saved.document.blocks.filter(block => block.id === 'keep-reference')};
  await saveDocumentFrom(db, {document, expectedRevision: saved.page.revision, saveReason: 'manual'});
  const pageLink = await db.get("select target_snapshot_json,created_at from note_links where id='page-link'", []) as SqlRow;
  assert.deepEqual([readText(pageLink, 'target_snapshot_json'), readText(pageLink, 'created_at')], ['{"labelSnapshot":"Page relationship","custom":true}', 'original-time']);
  const retained = await db.get("select target_snapshot_json from note_links where source_block_id='keep-reference'", []) as SqlRow;
  assert.equal(jsonField(jsonParse(readText(retained, 'target_snapshot_json')), 'custom'), 1n);
  assert.equal(await count(db, 'select count(*) from note_links where source_page_id=?1', [saved.page.id]), 2n);
});
test('late_failure_restores_removed_semantic_links_with_the_whole_note_transaction', async context => {
  const [db, saved] = await repeatedLinkFixture(context, true), original = await state(db);
  const document: NoteDocument = {...saved.document, blocks: saved.document.blocks.filter(block => block.id === 'keep-reference')};
  await db.exec("create temp trigger reject_link_reset before update on note_index_state begin select raise(abort, 'late link reset failure'); end;");
  await assert.rejects(saveDocumentFrom(db, {document, expectedRevision: saved.page.revision, saveReason: 'manual'}), /late link reset failure/u);
  assert.deepEqual(await state(db), original);
});
