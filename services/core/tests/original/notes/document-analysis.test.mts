// Both original core/notes/document_analysis/tests.rs assertions, c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createNoteTextProjection} from '@research-assistant/note-query';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {NoteDocument} from '../../../../src/notes/model.mts';
import {analyzeWithExternalAssets} from '../../../../src/notes/document-analysis.mts';
import {validateDocument} from '../../../../src/notes/document-validation.mts';

function document(assetId: string): NoteDocument {
  return {schemaVersion: 1n, pageId: 'projection', title: null, blocks: [{id: 'image', type: 'image', props: {},
    content: {kind: 'asset', assetId, displayName: 'figure.png', mimeType: 'image/png', caption: 'Synthetic figure'}, children: []}]};
}
test('core_assets_require_content_hashes_while_external_analysis_retains_exact_document', () => {
  const original = document('5051bdcd-c40b-48b6-b191-201f1fa30bc1');
  assert.throws(() => validateDocument(original), {message: '资产 ID 无效'});
  const external = analyzeWithExternalAssets(structuredClone(original), createNoteTextProjection());
  assert.deepEqual(external.document, original);
  assert.ok(external.result.kind === 'ready' && external.result.text.includes('Synthetic figure'));
  validateDocument(document('a'.repeat(64)));
});
test('external_assets_retain_structure_caption_and_field_limits', () => {
  const uuid = '5051bdcd-c40b-48b6-b191-201f1fa30bc1', runtime = createNoteTextProjection();
  for (const [key, invalid] of [['displayName', 'a'.repeat(1001)], ['mimeType', false], ['caption', '字'.repeat(4001)]] as const) {
    const input = document(uuid), block = input.blocks[0]; assert.ok(block);
    const changed = {...input, blocks: [{...block, content: {...block.content as Record<string, JsonValue>, [key]: invalid}}]};
    assert.equal(analyzeWithExternalAssets(changed, runtime).result.kind, 'invalid');
  }
  const input = document(uuid), duplicate = input.blocks[0]; assert.ok(duplicate);
  const result = analyzeWithExternalAssets({...input, blocks: [{...duplicate, children: [structuredClone(duplicate)]}]}, runtime).result;
  assert.ok(result.kind === 'invalid' && result.cause === '笔记块 ID 为空、过长或重复');
});
