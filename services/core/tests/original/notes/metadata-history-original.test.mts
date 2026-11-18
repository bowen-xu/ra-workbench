// All original notes/metadata_history/tests.rs cases and helpers, c54f796; source only.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {Connection} from '../../../src/storage/connection.mts';
import {NoteDocumentSerde, type NoteDocument} from '../../../src/notes/model.mts';
import {BatchReceiptSerde, applyFrom} from '../../../src/notes/metadata-batch.mts';
import {replayFrom, ReplayRequestSerde, type ReplayRequest} from '../../../src/notes/metadata-history.mts';
import {createPageFrom, pageFrom} from '../../../src/notes/page-repository.mts';
import {loadDocumentFrom, loadDocumentValue, saveDocumentFrom} from '../../../src/notes/document-repository.mts';
import {storeBaseline} from '../../../src/notes/hbs.mts';
import {deferredTransaction} from '../../../src/notes/transaction.mts';
import {jsonField, jsonText, readText} from '../../../src/notes/sql-values.mts';
import {migratedConnection, count, row} from './document-save-fixture.mts';
async function fixture(t: TestContext) {
  const db = await migratedConnection(t), draft = (title: string) => ({title, parentPageId: null, parentBlockPosition: null});
  const parent = await createPageFrom(db, draft('Parent')), child = await createPageFrom(db, draft('Child'));
  const doc: NoteDocument = {...structuredClone(parent.document), blocks: [
    {id: 'body', type: 'paragraph', props: {}, children: [], content: {kind: 'inline', items: [{type: 'text', text: 'accepted', styles: []}]}},
    {id: 'entry', type: 'researchObjectReference', props: {pageEntry: true}, children: [], content: {kind: 'reference', targetKind: 'note_page', targetId: child.page.id, labelSnapshot: 'Child', quoteSnapshot: ''}},
    {id: 'ordinary', type: 'researchObjectReference', props: {}, children: [], content: {kind: 'reference', targetKind: 'note_page', targetId: child.page.id, labelSnapshot: 'Child', quoteSnapshot: ''}}
  ]};
  await saveDocumentFrom(db, {document: structuredClone(doc), expectedRevision: parent.page.revision, saveReason: 'manual'}); await deferredTransaction(db, tx => storeBaseline(tx, parent.page.id, doc));
  return {db, parent: parent.page.id, child: child.page.id};
}
async function deletion(db: Connection, id: string) {const page = await pageFrom(db, id); return applyFrom(db, {operationId: 'delete', action: 'trash', items: [{id, expectedRevision: page.revision}]});}
async function request(db: Connection, id: string, direction: string, operation: string): Promise<ReplayRequest> {
  return {operationId: operation, sourceOperationId: 'delete', direction, items: [{id, expectedRevision: (await pageFrom(db, id)).revision}]};
}
function firstText(doc: NoteDocument): string | undefined {const first = doc.blocks[0]; const items = first ? jsonField(first.content, 'items') : undefined; return Array.isArray(items) && items[0] !== undefined ? jsonText(items[0], 'text') : undefined;}
test('undo_redo_uses_the_same_atomic_metadata_receipts_and_keeps_later_text_and_ordinary_links', async t => {
  const {db, parent, child} = await fixture(t); await deletion(db, child); const source = await loadDocumentFrom(db, parent);
  const changed: NoteDocument = {...source.document, blocks: source.document.blocks.map((block, i) => i === 0 ? {...block, content: {kind: 'inline', items: [{type: 'text', text: 'later pending text', styles: []}]}} : block)};
  await saveDocumentFrom(db, {document: changed, expectedRevision: source.page.revision, saveReason: 'manual'});
  for (const [direction, id] of [['undo', 'u1'], ['redo', 'r1'], ['undo', 'u2']] as const) {
    const req = await request(db, child, direction, id), encoded = ReplayRequestSerde.encode(req), receipt = await replayFrom(db, req), duplicate = await replayFrom(db, ReplayRequestSerde.decode(encoded));
    assert.deepEqual(BatchReceiptSerde.encode(receipt), BatchReceiptSerde.encode(duplicate)); const doc = await loadDocumentValue(db, parent);
    assert.equal(firstText(doc), 'later pending text'); assert.ok(doc.blocks.some(v => v.id === 'ordinary')); assert.equal(doc.blocks.some(v => v.id === 'entry'), direction === 'undo');
    assert.equal((await pageFrom(db, child)).status, direction === 'undo' ? 'active' : 'trashed');
    const raw = readText(await row(db, 'select baseline_json from hbs_note_baselines where page_id=?1', [parent]), 'baseline_json'), baseline = NoteDocumentSerde.decode(new TextEncoder().encode(raw));
    assert.equal(firstText(baseline), 'accepted'); assert.equal(baseline.blocks.some(v => v.id === 'entry'), direction === 'undo');
  }
});
test('failed_entry_restore_rolls_back_status_body_and_replay_receipt', async t => {
  const {db, parent, child} = await fixture(t); await deletion(db, child); await db.run("update hbs_note_baselines set baseline_json='{}' where page_id=?1", [parent]);
  await assert.rejects(replayFrom(db, await request(db, child, 'undo', 'failed'))); assert.equal((await pageFrom(db, child)).status, 'trashed');
  assert.ok(!(await loadDocumentValue(db, parent)).blocks.some(v => v.id === 'entry')); assert.equal(await count(db, "select count(*) from note_metadata_batch_receipts where operation_id='failed'"), 0n);
});
test('undo_restores_archived_status_and_rejects_stale_or_retargeted_requests', async t => {
  const {db, child} = await fixture(t), current = await pageFrom(db, child); await applyFrom(db, {operationId: 'archive', action: 'archive', items: [{id: child, expectedRevision: current.revision}]});
  await deletion(db, child); await replayFrom(db, await request(db, child, 'undo', 'u')); assert.equal((await pageFrom(db, child)).status, 'archived');
  await assert.rejects(replayFrom(db, await request(db, child, 'undo', 'stale')));
});
test('undo_does_not_restore_a_previously_trashed_legacy_descendant', async t => {
  const {db, parent} = await fixture(t), old = await createPageFrom(db, {title: 'Old', parentPageId: parent, parentBlockPosition: null});
  await applyFrom(db, {operationId: 'old-delete', action: 'trash', items: [{id: old.page.id, expectedRevision: old.page.revision}]}); await deletion(db, parent);
  await replayFrom(db, await request(db, parent, 'undo', 'parent-undo')); assert.equal((await pageFrom(db, parent)).status, 'active'); assert.equal((await pageFrom(db, old.page.id)).status, 'trashed');
});
