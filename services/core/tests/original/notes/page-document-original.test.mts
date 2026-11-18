// Complete eight original notes/tests.rs cases, Workbench c54f796. Source transfer only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NotePageSerde, type NoteDocument} from '../../../src/notes/model.mts';
import {createPageFrom, listPagesFrom, movePageFrom, setPageStatusFrom, updatePageFrom} from '../../../src/notes/page-repository.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../src/notes/document-repository.mts';
import {listBacklinksFrom} from '../../../src/notes/link-repository.mts';
import {migratedConnection, count} from './document-save-fixture.mts';
import {jsonField, jsonText} from '../../../src/notes/sql-values.mts';

test('ipc_output_omits_absent_optional_fields', async t => {
  const db = await migratedConnection(t);
  const root = await createPageFrom(db, {title: '根页面', parentPageId: null, parentBlockPosition: null});
  const child = await createPageFrom(db, {title: '子页面', parentPageId: root.page.id, parentBlockPosition: null});
  const rootJson = decodeJsonValue(NotePageSerde.encode(root.page));
  assert.equal(jsonField(rootJson, 'parentPageId'), undefined); assert.equal(jsonField(rootJson, 'trashedAt'), undefined);
  assert.equal(jsonText(decodeJsonValue(NotePageSerde.encode(child.page)), 'parentPageId'), root.page.id);
});
test('page_document_save_is_versioned_and_atomic', async t => {
  const db = await migratedConnection(t), created = await createPageFrom(db, {title: '研究笔记', parentPageId: null, parentBlockPosition: null});
  const document: NoteDocument = {title: null, schemaVersion: 1n, pageId: created.page.id, blocks: [{id: 'block-a', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: '可恢复内容', styles: []}]}, children: []}]};
  const saved = await saveDocumentFrom(db, {document: structuredClone(document), expectedRevision: 0n, saveReason: 'manual'});
  assert.equal(saved.page.revision, 1n); assert.equal((await loadDocumentFrom(db, created.page.id)).document.blocks[0]?.id, 'block-a');
  await assert.rejects(saveDocumentFrom(db, {document, expectedRevision: 0n, saveReason: 'autosave'}), /当前版本为 1/);
});
test('first_autosave_keeps_a_recoverable_baseline_after_metadata_changes', async t => {
  const db = await migratedConnection(t), created = await createPageFrom(db, {title: '无标题', parentPageId: null, parentBlockPosition: null});
  const page = await updatePageFrom(db, {pageId: created.page.id, title: '命名后的页面', isFavorite: null, projectIds: null, tagIds: null, expectedRevision: 0n});
  await saveDocumentFrom(db, {document: created.document, expectedRevision: page.revision, saveReason: 'autosave'});
  assert.equal(await count(db, 'select count(*) from note_revisions where page_id = ?1', [page.id]), 1n);
});
test('page_tree_rejects_cycles', async t => {
  const db = await migratedConnection(t), parent = await createPageFrom(db, {title: '父页面', parentPageId: null, parentBlockPosition: null});
  const child = await createPageFrom(db, {title: '子页面', parentPageId: parent.page.id, parentBlockPosition: null});
  const parentRevision = (await loadDocumentFrom(db, parent.page.id)).page.revision;
  await assert.rejects(movePageFrom(db, {pageId: parent.page.id, parentPageId: child.page.id, position: 0n, expectedRevision: parentRevision}), /环路/);
});
test('child_pages_are_transactional_document_blocks', async t => {
  const db = await migratedConnection(t), parent = await createPageFrom(db, {title: '父页面', parentPageId: null, parentBlockPosition: null});
  const child = await createPageFrom(db, {title: '子页面', parentPageId: parent.page.id, parentBlockPosition: null});
  const loadedParent = await loadDocumentFrom(db, parent.page.id), childBlock = loadedParent.document.blocks.find(block => block.type === 'childPage');
  assert.ok(childBlock); assert.equal(loadedParent.page.revision, 1n); assert.equal(jsonText(childBlock.content, 'targetId'), child.page.id);
  const renamed = await updatePageFrom(db, {pageId: child.page.id, title: '更新后的子页面', isFavorite: null, projectIds: null, tagIds: null, expectedRevision: child.page.revision});
  const renamedParent = await loadDocumentFrom(db, parent.page.id); assert.equal(renamedParent.page.revision, 2n);
  const renamedChild = renamedParent.document.blocks.find(block => block.type === 'childPage'); assert.equal(renamedChild ? jsonText(renamedChild.content, 'labelSnapshot') : undefined, '更新后的子页面');
  const trashed = await setPageStatusFrom(db, {id: renamed.id, status: 'trashed', expectedRevision: renamed.revision});
  assert.ok((await loadDocumentFrom(db, parent.page.id)).document.blocks.every(block => block.type !== 'childPage'));
  await setPageStatusFrom(db, {id: trashed.id, status: 'active', expectedRevision: trashed.revision});
  assert.ok((await loadDocumentFrom(db, parent.page.id)).document.blocks.some(block => block.type === 'childPage'));
  const restoredParent = await loadDocumentFrom(db, parent.page.id);
  const withoutChild: NoteDocument = {title: null, schemaVersion: restoredParent.document.schemaVersion, pageId: restoredParent.document.pageId, blocks: restoredParent.document.blocks.filter(block => block.type !== 'childPage')};
  await saveDocumentFrom(db, {document: withoutChild, expectedRevision: restoredParent.page.revision, saveReason: 'structure'});
  assert.equal((await loadDocumentFrom(db, child.page.id)).page.status, 'trashed');
});
test('child_page_creation_preserves_the_requested_parent_block_position', async t => {
  const db = await migratedConnection(t), parent = await createPageFrom(db, {title: '父页面', parentPageId: null, parentBlockPosition: null});
  const trailing = await createPageFrom(db, {title: '末尾子页面', parentPageId: parent.page.id, parentBlockPosition: null});
  const leading = await createPageFrom(db, {title: '光标子页面', parentPageId: parent.page.id, parentBlockPosition: 0n});
  const loaded = await loadDocumentFrom(db, parent.page.id);
  assert.deepEqual(loaded.document.blocks.map(block => [block.type, jsonText(block.content, 'targetId')]), [['childPage', leading.page.id], ['paragraph', undefined], ['childPage', trailing.page.id]]);
  assert.deepEqual((await listPagesFrom(db, null)).filter(page => page.parentPageId === parent.page.id).map(page => [page.id, page.position, page.revision]), [[leading.page.id, 0n, 0n], [trailing.page.id, 1n, 1n]]);
});
test('page_move_reorders_siblings_without_duplicate_positions', async t => {
  const db = await migratedConnection(t), first = await createPageFrom(db, {title: '一', parentPageId: null, parentBlockPosition: null});
  const second = await createPageFrom(db, {title: '二', parentPageId: null, parentBlockPosition: null}), third = await createPageFrom(db, {title: '三', parentPageId: null, parentBlockPosition: null});
  await movePageFrom(db, {pageId: third.page.id, parentPageId: null, position: 0n, expectedRevision: 0n}); const pages = await listPagesFrom(db, null);
  assert.deepEqual(pages.map(page => page.title), ['三', '一', '二']); assert.deepEqual(pages.map(page => page.position), [0n, 1n, 2n]);
  assert.equal(pages.find(page => page.id === first.page.id)?.revision, 1n); assert.equal(pages.find(page => page.id === second.page.id)?.revision, 1n);
});
test('document_save_tracks_managed_assets_and_semantic_links', async t => {
  const db = await migratedConnection(t);
  await db.run("insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n         values (?1, 'bb/bb/asset', 'image/png', 3, 'now')", ['b'.repeat(64)]);
  const source = await createPageFrom(db, {title: 'Source', parentPageId: null, parentBlockPosition: null}), target = await createPageFrom(db, {title: 'Target', parentPageId: null, parentBlockPosition: null});
  const document: NoteDocument = {title: null, schemaVersion: 1n, pageId: source.page.id, blocks: [
    {id: 'asset-block', type: 'image', props: {}, content: {kind: 'asset', assetId: 'b'.repeat(64), displayName: 'figure.png', mimeType: 'image/png', caption: ''}, children: []},
    {id: 'reference-block', type: 'researchObjectReference', props: {}, content: {kind: 'reference', targetKind: 'note_page', targetId: target.page.id, labelSnapshot: 'Target', quoteSnapshot: ''}, children: []}
  ]};
  await saveDocumentFrom(db, {document, expectedRevision: 0n, saveReason: 'manual'});
  assert.equal(await count(db, "select count(*) from note_block_assets where block_id = 'asset-block'"), 1n);
  assert.equal((await listBacklinksFrom(db, 'note_page', target.page.id)).length, 1);
});
