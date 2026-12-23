import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {NoteDocument, NoteDocumentBlock} from '../../src/notes/model.mts';
import {knownBlock, validateDocument, validatePreserving} from '../../src/notes/document-validation.mts';
import {loadDocumentValue, plainText, saveDocumentFrom} from '../../src/notes/document-repository.mts';
import {createPageFrom} from '../../src/notes/page-repository.mts';
import {documentText} from '../../src/notes/catalog/text-projection.mts';
import {preview} from '../../src/notes/agent-rewrite.mts';
import {definitions as noteToolDefinitions} from '../../src/agent/note-tools.mts';
import {inlineMapping, render, renderBlock} from '../../src/notes/text-view/index.mts';
import {candidate} from '../../src/notes/text-view/reconcile.mts';
import {NotesError} from '../../src/notes/error.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {block as frozenBlock, source as frozenSource} from '../original/notes/agent-rewrite-fixture.mts';

function extensionBlock(
  id: string,
  extensionId: JsonValue = 'sample.panel',
  extensionLabel: JsonValue = '扩展块',
  payloadJson: JsonValue = '{"secret":"opaque-block-payload"}',
  fallbackText: JsonValue = '扩展块快照',
): NoteDocumentBlock {
  return {
    id,
    type: 'extensionBlock',
    props: {},
    children: [],
    content: {kind: 'extension', extensionId, extensionLabel, payloadJson, fallbackText},
  };
}

function inlineExtensionItem(
  extensionId: JsonValue = 'sample.token',
  extensionLabel: JsonValue = '行内扩展',
  payloadJson: JsonValue = '{"secret":"opaque-inline-payload"}',
  fallbackText: JsonValue = '[快照1]',
): JsonValue {
  return {type: 'inlineExtension', extensionId, extensionLabel, payloadJson, fallbackText};
}

function inlineParagraph(id: string, ...items: JsonValue[]): NoteDocumentBlock {
  return {id, type: 'paragraph', props: {}, children: [], content: {kind: 'inline', items}};
}

const document = (...blocks: readonly NoteDocumentBlock[]): NoteDocument => ({
  title: null,
  schemaVersion: 1n,
  pageId: 'page',
  blocks,
});

test('validates extensionBlock and inlineExtension shapes and budgets', () => {
  assert.equal(knownBlock('extensionBlock'), true);
  assert.doesNotThrow(() => validateDocument(document(
    inlineParagraph('p1', {type: 'text', text: '前文 ', styles: []}, inlineExtensionItem()),
    extensionBlock('ext-1', 'a', 'l', '{}', 'ok'),
  )));
  assert.doesNotThrow(() => validateDocument(document(
    extensionBlock('ext-2', 'x.y-z_1', 'a'.repeat(240), 'p'.repeat(65_536), 'f'.repeat(8_000)),
  )));

  for (const badId of ['', 'Bad', '1bad', 'bad id', '-bad', 'a'.repeat(65)]) {
    assert.throws(
      () => validateDocument(document(extensionBlock('ext-bad', badId))),
      /扩展标识\s*(无效|过长)/u,
    );
    assert.throws(
      () => validateDocument(document(inlineParagraph('p-bad', inlineExtensionItem(badId)))),
      /扩展标识\s*(无效|过长)/u,
    );
  }

  assert.throws(
    () => validateDocument(document(inlineParagraph('p-big', inlineExtensionItem('sample.token', '标签', 'x'.repeat(32_769), 'f')))),
    /扩展数据 过长/u,
  );
  assert.throws(
    () => validateDocument(document(inlineParagraph('p-big-fb', inlineExtensionItem('sample.token', '标签', '{}', 'x'.repeat(2_001))))),
    /扩展文本 过长/u,
  );
  assert.throws(
    () => validateDocument(document(extensionBlock('ext-big', 'sample.panel', '标签', 'x'.repeat(65_537), 'f'))),
    /扩展数据 过长/u,
  );
  assert.throws(
    () => validateDocument(document(extensionBlock('ext-big-fb', 'sample.panel', '标签', '{}', 'x'.repeat(8_001)))),
    /扩展文本 过长/u,
  );

  const missingField: NoteDocumentBlock = {
    id: 'broken',
    type: 'extensionBlock',
    props: {},
    children: [],
    content: {kind: 'extension', extensionId: 'sample.panel', extensionLabel: '标签', fallbackText: '文本'},
  };
  assert.throws(() => validateDocument(document(missingField)), /扩展数据 无效/u);
});

test('validatePreserving retains extensionBlock and inlineExtension across moves', () => {
  const before = document(
    inlineParagraph('p1', {type: 'text', text: '文本', styles: []}, inlineExtensionItem()),
    extensionBlock('ext-1'),
  );
  const after = document(extensionBlock('ext-1'), before.blocks[0]!);
  assert.doesNotThrow(() => validatePreserving(after, before));
});

test('indexes fallbackText only for plainText and catalog text projection', () => {
  const para = inlineParagraph('p1', {type: 'text', text: '正文 ', styles: []}, inlineExtensionItem());
  const ext = extensionBlock('ext-1');
  assert.equal(plainText(para.content), '正文  [快照1]');
  assert.equal(plainText(ext.content), '扩展块快照');
  assert.equal(documentText(document(para, ext)), '正文 [快照1]\n扩展块快照');
  assert.equal(documentText(document(para, ext)).includes('opaque-'), false);
});

test('text-view hides payloadJson behind opaque tokens, preserves unchanged nodes, and blocks forgery', () => {
  const ext = extensionBlock('ext-1');
  const para = inlineParagraph(
    'p1',
    {type: 'text', text: '前文 ', styles: []},
    inlineExtensionItem(),
    {type: 'text', text: ' 后文', styles: []},
  );
  const before = document(para, ext);
  const blockPlaceholder = renderBlock(ext);
  assert.match(blockPlaceholder, /^<file src="opaque:\/\/[0-9a-f]{64}" name="extension"\/>$/u);

  const rendered = render(before, '测试笔记');
  assert.match(rendered, /<extension-token src="opaque:\/\/[0-9a-f]{64}" label="\[快照1\]"\/>/u);
  assert.equal(/opaque-block-payload|opaque-inline-payload|sample\.panel|sample\.token/u.test(rendered), false);

  // Unchanged round-trip preserves exact payloads and IDs.
  const [title, roundTripped] = candidate(before, rendered);
  assert.equal(title, '测试笔记');
  assert.deepEqual(roundTripped, before);

  // Editing surrounding prose preserves inlineExtension verbatim.
  const editedText = rendered.replace('前文', '改写前文');
  const [, edited] = candidate(before, editedText);
  assert.equal(edited.blocks[0]?.id, 'p1');
  assert.deepEqual(edited.blocks[0]?.content, {
    kind: 'inline',
    items: [
      {type: 'text', text: '改写前文 ', styles: []},
      inlineExtensionItem(),
      {type: 'text', text: ' 后文', styles: []},
    ],
  });
  assert.deepEqual(edited.blocks[1], ext);

  // Converting paragraph -> heading preserves inlineExtension via candidate validation.
  const promoted = rendered.replace('前文', '## 前文');
  const [, promotedDoc] = candidate(before, promoted);
  assert.equal(promotedDoc.blocks[0]?.type, 'heading');
  assert.deepEqual((promotedDoc.blocks[0]?.content as {items: unknown[]}).items[1], inlineExtensionItem());

  // Moving block extension preserves block identity and payload.
  const reorderedView = rendered.replace(`\n\n${blockPlaceholder}`, '').replace('前文', `${blockPlaceholder}\n\n前文`);
  const [, reordered] = candidate(before, reorderedView);
  assert.deepEqual(reordered.blocks.map(block => block.id), ['ext-1', 'p1']);
  assert.deepEqual(reordered.blocks[0], ext);

  // Deleting inlineExtension removes it cleanly.
  const deletedInlineView = rendered.replace(/<extension-token [^>]+>/u, '');
  const [, deletedInline] = candidate(before, deletedInlineView);
  assert.deepEqual(deletedInline.blocks[0]?.content, {
    kind: 'inline',
    items: [{type: 'text', text: '前文  后文', styles: []}],
  });

  // A paragraph containing solely an inlineExtension round-trips cleanly.
  const soloBefore = document(inlineParagraph('p-solo', inlineExtensionItem()));
  const soloRendered = render(soloBefore, '独立段落');
  const [soloTitle, soloAfter] = candidate(soloBefore, soloRendered);
  assert.equal(soloTitle, '独立段落');
  assert.deepEqual(soloAfter, soloBefore);

  // Forged opaque block handle is rejected.
  const forgedBlock = rendered.replace(blockPlaceholder, `<file src="opaque://${'f'.repeat(64)}" name="extension"/>`);
  assert.throws(() => candidate(before, forgedBlock), /opaque blocks must be preserved unchanged/u);

  // Forged inline token handle in existing or new paragraph is rejected.
  const forgedInline = rendered.replace(/<extension-token src="opaque:\/\/[0-9a-f]{64}"/u, `<extension-token src="opaque://${'e'.repeat(64)}"`);
  assert.throws(() => candidate(before, forgedInline), /opaque inline extensions must be preserved unchanged/u);

  const forgedNewParagraph = `${rendered}\n新增 <extension-token src="opaque://${'d'.repeat(64)}" label="伪造"/>\n`;
  assert.throws(() => candidate(before, forgedNewParagraph), /opaque inline extensions must be preserved unchanged/u);

  // Mutated label attribute on existing inline token is rejected.
  const mutatedLabel = rendered.replace('label="[快照1]"', 'label="[篡改]"');
  assert.throws(() => candidate(before, mutatedLabel), /opaque inline extensions must be preserved unchanged/u);

  // Over-duplicating an existing inline token into a new standalone paragraph beyond before's multiplicity is rejected.
  const tokenMatch = /<extension-token src="opaque:\/\/[0-9a-f]{64}" label="\[快照1\]"\/>/u.exec(rendered)?.[0];
  assert.ok(tokenMatch);
  const duplicated = `${rendered}\n${tokenMatch}\n`;
  assert.throws(() => candidate(before, duplicated), /opaque inline extensions must be preserved unchanged/u);

  // Direct inlineMapping call rejects fabricated inlineExtension.
  assert.throws(
    () => inlineMapping.content(
      {kind: 'inline', items: [{type: 'text', text: '原文', styles: []}]},
      {kind: 'inline', items: [inlineExtensionItem()]},
    ),
    /opaque inline extensions must be preserved unchanged/u,
  );
});

test('agent-rewrite preserves inlineExtension verbatim and blocks mutation while note-tools declares schema', () => {
  const token = inlineExtensionItem();
  const block = {
    ...frozenBlock('p1'),
    props: {},
    content: {kind: 'inline', items: [{type: 'text', text: 'Original ', styles: []}, token]},
  };
  const evidence = frozenSource([block], null);

  const validRewrite = preview(evidence, [{
    blockId: 'p1',
    content: {kind: 'inline', items: [{type: 'text', text: 'Revised ', styles: []}, token]},
  }]);
  assert.equal(validRewrite.length, 1);

  assert.throws(() => preview(evidence, [{
    blockId: 'p1',
    content: {
      kind: 'inline',
      items: [
        {type: 'text', text: 'Revised ', styles: []},
        inlineExtensionItem('sample.token', '行内扩展', '{"secret":"mutated"}', '[快照1]'),
      ],
    },
  }]));

  assert.throws(() => preview(evidence, [{
    blockId: 'p1',
    content: {kind: 'inline', items: [{type: 'text', text: 'Revised ', styles: []}]},
  }]));

  const toolDef = noteToolDefinitions()[0];
  assert.ok(toolDef);
  const schemaJson = new TextDecoder().decode(encodeCanonicalJsonValue(toolDef.parameters));
  assert.equal(schemaJson.includes('inlineExtension'), true);
});

test('persists extensionBlock and inlineExtension in SQLite, stores fallbackText, and rejects invalid writes', async context => {
  const db = await migratedConnection(context);
  const page = await createPageFrom(db, {title: 'Generic extension test', parentPageId: null, parentBlockPosition: null});
  const para = inlineParagraph('p1', {type: 'text', text: '前文 ', styles: []}, inlineExtensionItem());
  const ext = extensionBlock('ext-1');
  const blocks = [para, ext];

  const saved = await saveDocumentFrom(db, {
    document: {...page.document, blocks},
    expectedRevision: page.page.revision,
    saveReason: 'manual',
  });
  assert.equal(saved.page.revision, page.page.revision + 1n);
  assert.deepEqual((await loadDocumentValue(db, page.page.id)).blocks, blocks);
  assert.equal((await db.get('select plain_text from note_blocks where id=?1', ['p1']))?.plain_text, '前文  [快照1]');
  assert.equal((await db.get('select plain_text from note_blocks where id=?1', ['ext-1']))?.plain_text, '扩展块快照');

  await assert.rejects(
    saveDocumentFrom(db, {
      document: {...page.document, blocks: [para, extensionBlock('ext-1', 'Invalid Id')]},
      expectedRevision: saved.page.revision,
      saveReason: 'manual',
    }),
    (cause: unknown) => cause instanceof NotesError && cause.kind === 'InvalidInput' && /扩展标识无效/u.test(cause.message),
  );
  assert.deepEqual((await loadDocumentValue(db, page.page.id)).blocks, blocks);
});

test('regression: text-view rejects forged or duplicated opaque extensionBlock placeholders', () => {
  const para = inlineParagraph('p1', {type: 'text', text: '正文', styles: []});
  const ext = extensionBlock('ext-1');
  const before = document(para, ext);
  const rendered = render(before, 'Opaque Block Forgery');
  const blockPlaceholder = renderBlock(ext);

  // Inserting a brand-new forged opaque extension block must be rejected.
  const forgedInsert = `${rendered}\n<file src="opaque://${'f'.repeat(64)}" name="extension"/>\n`;
  assert.throws(() => candidate(before, forgedInsert), /opaque blocks must be preserved unchanged|invented future block/u);

  // Duplicating an existing opaque extension block placeholder must also be rejected.
  const duplicatedBlock = `${rendered}\n${blockPlaceholder}\n`;
  assert.throws(() => candidate(before, duplicatedBlock), /opaque blocks must be preserved unchanged|invented future block/u);
});

test('regression: text-view allows moving or swapping unchanged extension-token across existing paragraphs', () => {
  const t1 = inlineExtensionItem('sample.token', '行内扩展', '{"secret":"A"}', '[1]');
  const t2 = inlineExtensionItem('sample.token', '行内扩展', '{"secret":"B"}', '[2]');
  const beforeMove = document(
    inlineParagraph('p1', {type: 'text', text: 'Alpha ', styles: []}, t1),
    inlineParagraph('p2', {type: 'text', text: 'Beta', styles: []}),
  );
  const renderedMove = render(beforeMove, 'Move Inline');
  const token1 = /<extension-token [^>]+>/u.exec(renderedMove)?.[0];
  assert.ok(token1);
  const movedView = renderedMove.replace(`Alpha&#32;${token1}`, 'Alpha').replace('Beta', `Beta ${token1}`);
  const [, movedDoc] = candidate(beforeMove, movedView);
  assert.deepEqual(movedDoc.blocks[0]?.content, {kind: 'inline', items: [{type: 'text', text: 'Alpha', styles: []}]});
  assert.deepEqual(movedDoc.blocks[1]?.content, {kind: 'inline', items: [{type: 'text', text: 'Beta ', styles: []}, t1]});

  const beforeSwap = document(
    inlineParagraph('p1', {type: 'text', text: 'Alpha ', styles: []}, t1),
    inlineParagraph('p2', {type: 'text', text: 'Beta ', styles: []}, t2),
  );
  const renderedSwap = render(beforeSwap, 'Swap Inline');
  const tokens = [...renderedSwap.matchAll(/<extension-token [^>]+>/gu)].map(match => match[0]);
  assert.equal(tokens.length, 2);
  const swappedView = renderedSwap.replace(tokens[0]!, 'TMP_TOKEN').replace(tokens[1]!, tokens[0]!).replace('TMP_TOKEN', tokens[1]!);
  const [, swappedDoc] = candidate(beforeSwap, swappedView);
  assert.deepEqual((swappedDoc.blocks[0]?.content as {items: unknown[]}).items[1], t2);
  assert.deepEqual((swappedDoc.blocks[1]?.content as {items: unknown[]}).items[1], t1);
});

test('regression: text-view preserves inlineExtension round-trip with multiline or empty fallbackText', () => {
  for (const [label, fallback] of [
    ['标签', 'line1\nline2'],
    ['标签', 'line1\n\nline2'],
    ['', ''],
  ] as const) {
    const before = document(
      inlineParagraph('p1', {type: 'text', text: 'Prefix ', styles: []}, inlineExtensionItem('sample.token', label, '{"k":1}', fallback)),
    );
    const rendered = render(before, 'Edge Fallback');
    const [, after] = candidate(before, rendered);
    assert.deepEqual(after, before);
  }
});
