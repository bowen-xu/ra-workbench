import {object as requireJsonObject} from "../serde-value.mts";
// Original core/notes/document_validation.rs inline tests and document_caption_tests.rs.
// Source transfer only: preserve original assertions; compilation/execution is deferred.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {validateDocument} from '../../../src/notes/document-validation.mts';
import {NoteDocumentSerde} from '../../../src/notes/model.mts';
import type {NoteDocument} from '../../../src/notes/model.mts';
interface Block {id: string; type: string; props: {[key: string]: JsonValue}; content: {[key: string]: JsonValue}; children: Block[]}
interface Document {title: string | null; schemaVersion: bigint; pageId: string; blocks: Block[]}
function document(content: Block['content']): Document {
  return {title: null, schemaVersion: 1n, pageId: 'page', blocks: [{id: 'block', type: 'paragraph', props: {}, content, children: []}]};
}
test('validates_document_semantics_at_the_ipc_boundary', () => {
  validateDocument(document({kind: 'inline', items: [{type: 'text', text: 'result', styles: ['bold']}]}));
  assert.throws(() => validateDocument(document({kind: 'inline', items: [{type: 'link', href: 'javascript:alert(1)', content: []}]})), /协议/u);
  assert.throws(() => validateDocument(document({kind: 'asset', assetId: 'bad'})), /内容类型/u);
});
test('validates_table_header_counts_without_requiring_them_for_older_tables', () => {
  const doc = document({kind: 'table', rows: [[{kind: 'inline', items: []}]]}); doc.blocks[0]!.type = 'table'; validateDocument(doc);
  for (const key of ['headerRows', 'headerCols']) {
    for (const count of [0n, 1n]) {doc.blocks[0]!.content[key] = count; validateDocument(doc);}
    for (const count of [-1n, 1.5, '1', 10_001n]) {doc.blocks[0]!.content[key] = count; assert.throws(() => validateDocument(doc), /表头/u);}
    delete doc.blocks[0]!.content[key];
  }
});
test('validates_styled_reference_labels', () => {
  const content: Block['content'] = {kind: 'inline', items: [{type: 'mention', targetKind: 'claim', targetId: 'item-1', labelSnapshot: 'Title',
    content: [{type: 'text', text: 'Title', styles: ['bold', 'italic', 'underline'], textColor: 'blue', backgroundColor: 'yellow'}]}]};
  validateDocument(document(structuredClone(content)));
  const unsafeColor = structuredClone(content), mention = (unsafeColor.items as {[key: string]: JsonValue}[])[0]!;
  (mention.content as {[key: string]: JsonValue}[])[0]!.textColor = 'url(evil)'; assert.throws(() => validateDocument(document(unsafeColor)));
  const nested = structuredClone(content), nestedMention = (nested.items as {[key: string]: JsonValue}[])[0]!;
  (nestedMention.content as {[key: string]: JsonValue}[])[0]!.type = 'mention'; assert.throws(() => validateDocument(document(nested)));
});
function captionDocument(kind: string, caption: JsonValue): NoteDocument {
  return {title: null, schemaVersion: 1n, pageId: 'caption-page', blocks: [{id: 'caption-block', type: kind,
    props: kind === 'table' ? {caption, textAlignment: 'center'} : {textAlignment: 'right', previewWidth: 273.5},
    content: kind === 'table' ? {kind: 'table', rows: [[{kind: 'inline', items: [{type: 'text', text: 'A', styles: []}]}]]}
      : {kind: 'asset', assetId: 'a'.repeat(64), displayName: 'image.png', mimeType: 'image/png', caption}, children: []}]};
}
test('captions_accept_four_thousand_utf16_units_including_cjk_and_surrogate_pairs', () => {
  for (const kind of ['image', 'table']) for (const caption of ['a'.repeat(4000), '文'.repeat(4000), '😀'.repeat(2000), '文\n'.repeat(2000)]) {
    assert.equal(caption.length, 4000); validateDocument(captionDocument(kind, caption));
  }
});
test('captions_reject_more_than_four_thousand_utf16_units_and_non_text_values', () => {
  for (const kind of ['image', 'table']) {
    for (const caption of ['a'.repeat(4001), '文'.repeat(4001), '😀'.repeat(2000) + 'a']) {
      assert.throws(() => validateDocument(captionDocument(kind, caption)), (error: unknown) => error instanceof Error && error.message.includes('说明') && error.message.includes('过长'));
    }
    for (const caption of [0n, true, null, {text: 'caption'}]) assert.throws(() => validateDocument(captionDocument(kind, caption)));
  }
});
test('caption_validation_preserves_literal_newlines_alignment_and_image_width', () => {
  for (const kind of ['image', 'table']) {
    const doc = captionDocument(kind, '第一行\n\nSecond line\r\n😀'), before = writeShape(NoteDocumentSerde.shape, doc);
    validateDocument(doc); const reopened = NoteDocumentSerde.decode(NoteDocumentSerde.encode(doc));
    assert.deepEqual(writeShape(NoteDocumentSerde.shape, reopened), before);
  }
});
test('legacy_table_caption_can_remain_absent', () => {
  const document = captionDocument('table', ''), props = document.blocks[0]?.props;
  assert.ok(props !== undefined && props !== null && typeof props === 'object' && !Array.isArray(props));
  delete requireJsonObject(props).caption; validateDocument(document); assert.equal(Object.hasOwn(props, 'caption'), false);
});
test('captions_still_count_original_utf8_bytes_once_towards_the_document_budget', () => {
  for (const kind of ['image', 'table']) {
    const document = captionDocument(kind, '文'.repeat(4000)), block = document.blocks[0]; assert.ok(block !== undefined);
    const blocks = Array.from({length: 350}, (_, index) => ({...structuredClone(block), id: `caption-${index}`}));
    validateDocument({...document, blocks});
    blocks.push(...Array.from({length: 350}, (_, index) => ({...structuredClone(block), id: `caption-${index + 350}`})));
    assert.throws(() => validateDocument({...document, blocks}), /文本总量/u);
  }
});
