import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {NoteDocument, NoteDocumentBlock} from '../../src/notes/model.mts';
import {knownBlock, validateDocument, validatePreserving} from '../../src/notes/document-validation.mts';
import {loadDocumentValue, plainText, saveDocumentFrom} from '../../src/notes/document-repository.mts';
import {createPageFrom} from '../../src/notes/page-repository.mts';
import {documentText} from '../../src/notes/catalog/text-projection.mts';
import {render, renderBlock} from '../../src/notes/text-view/render.mts';
import {candidate} from '../../src/notes/text-view/reconcile.mts';
import {NotesError} from '../../src/notes/error.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';

// A plugin owns the target. Core only checks the reference's shape, stores it
// and shows its label; the kind below names no real plugin.
function embed(id: string, embedKind: JsonValue = 'sample.diagram', targetId: JsonValue = 'target-1', label: JsonValue = '流程图'): NoteDocumentBlock {
  return {id, type: 'embed', props: {}, children: [], content: {kind: 'embed', embedKind, targetId, labelSnapshot: label}};
}
const paragraph: NoteDocumentBlock = {id: 'text', type: 'paragraph', props: {}, children: [],
  content: {kind: 'inline', items: [{type: 'text', text: '正文', styles: []}]}};
const document = (...blocks: readonly NoteDocumentBlock[]): NoteDocument => ({title: null, schemaVersion: 1n, pageId: 'page', blocks});

test('an embed block is a known block whose reference shape Core validates', () => {
  assert.equal(knownBlock('embed'), true);
  assert.doesNotThrow(() => validateDocument(document(paragraph, embed('one'))));
  assert.doesNotThrow(() => validateDocument(document(embed('one', 'a'), embed('nested', 'x.y-z_1', 't'.repeat(128), 'l'.repeat(1000)))));
  for (const kind of ['', 'Diagram', '1diagram', 'sample diagram', '-sample', 'a'.repeat(65)]) {
    assert.throws(() => validateDocument(document(embed('one', kind))), /嵌入内容类型\s*(无效|过长)/u, `kind ${JSON.stringify(kind)}`);
  }
  // An empty target is a reference not chosen yet; only over-long fields are refused.
  assert.doesNotThrow(() => validateDocument(document(embed('one', 'sample', '', ''))));
  for (const [target, label] of [['t'.repeat(129), 'l'], ['t', 'l'.repeat(1001)]] as const) {
    assert.throws(() => validateDocument(document(embed('one', 'sample', target, label))), /嵌入(目标|标签) 过长/u);
  }
  const broken: NoteDocumentBlock = {...embed('one'), content: {kind: 'embed', embedKind: 'sample.diagram', labelSnapshot: '流程图'}};
  assert.throws(() => validateDocument(document(broken)), /嵌入目标 无效/u);
});

test('an embed block keeps its label through a preserving save and a nested move', () => {
  const before = document(paragraph, embed('one'));
  const after = document({...embed('one'), children: []}, paragraph);
  assert.doesNotThrow(() => validatePreserving(after, before));
});

test('search text of an embed block is its stored label', () => {
  assert.equal(plainText(embed('one').content), '流程图');
  assert.equal(documentText(document(paragraph, embed('one'))), '正文\n流程图');
});

test('the authoring view shows an embed reference as an opaque block it keeps, moves or removes', () => {
  const block = embed('one', 'sample.diagram', 'target-1', '流程图');
  const placeholder = renderBlock(block);
  assert.match(placeholder, /^<file src="opaque:\/\/[0-9a-f]{64}" name="embed"\/>$/u);
  // Core cannot check a plugin's target, so neither the target nor a way to
  // write one is offered to the authoring view.
  assert.equal(/target-1|sample\.diagram/u.test(placeholder), false);
  const before = document(paragraph, {...embed('two'), children: [embed('nested')]}, block);
  const [title, after] = candidate(before, render(before, '标题'));
  assert.equal(title, '标题');
  assert.deepEqual(after, before);
  // Moving the reference keeps its block identity and stored content.
  const moved = render(before, '标题').replace(placeholder, '').replace('正文', `${placeholder}\n\n正文`);
  const [, reordered] = candidate(before, moved);
  assert.deepEqual(reordered.blocks.map(item => item.id), ['one', 'text', 'two']);
  assert.deepEqual(reordered.blocks[2]?.children.map(item => item.id), ['nested']);
  assert.deepEqual(reordered.blocks[0], block);
  // A reference rewritten in place is refused as a whole.
  const forged = render(before, '标题').replace(placeholder, placeholder.replace(/opaque:\/\/[0-9a-f]{64}/u, `opaque://${'f'.repeat(64)}`));
  assert.throws(() => candidate(before, forged), /opaque blocks must be preserved unchanged/u);
});

test('an embed reference is stored, searched by its label and read back from the real SQL worker', async context => {
  const db = await migratedConnection(context);
  const page = await createPageFrom(db, {title: 'Synthetic embed', parentPageId: null, parentBlockPosition: null});
  const blocks = [paragraph, embed('one')];
  const saved = await saveDocumentFrom(db, {document: {...page.document, blocks}, expectedRevision: page.page.revision, saveReason: 'manual'});
  assert.equal(saved.page.revision, page.page.revision + 1n);
  assert.deepEqual((await loadDocumentValue(db, page.page.id)).blocks, blocks);
  assert.equal((await db.get('select plain_text from note_blocks where id=?1', ['one']))?.plain_text, '流程图');
  assert.equal(Number((await db.get('select count(*) as value from note_links where source_page_id=?1', [page.page.id]))?.value), 0);

  // A reference a note cannot keep is refused as a whole; the stored note stays as saved.
  await assert.rejects(saveDocumentFrom(db, {document: {...page.document, blocks: [paragraph, embed('one', 'Not Valid')]},
    expectedRevision: saved.page.revision, saveReason: 'manual'}),
    (cause: unknown) => cause instanceof NotesError && cause.kind === 'InvalidInput' && /嵌入内容类型无效/u.test(cause.message));
  assert.deepEqual((await loadDocumentValue(db, page.page.id)).blocks, blocks);

  // The width a reader chose for the provider's picture is the one property the
  // reference keeps besides itself; it comes back as it was saved.
  const narrow: NoteDocumentBlock = {...embed('one'), props: {previewScale: 55}};
  const narrowed = await saveDocumentFrom(db, {document: {...page.document, blocks: [paragraph, narrow]},
    expectedRevision: saved.page.revision, saveReason: 'manual'});
  assert.equal(narrowed.page.revision, saved.page.revision + 1n);
  assert.deepEqual((await loadDocumentValue(db, page.page.id)).blocks, [paragraph, narrow]);
});
