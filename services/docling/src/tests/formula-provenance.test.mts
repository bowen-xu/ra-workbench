/** Original assembly/export regressions; complete engine binding is repaired centrally. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { DoclingDocument, PdfPage, assemblePage, stampPageNo } from '../engine/assembly.mts';

function formulaJson(text: string | null, latex: string | null, rotation: number) {
  const cells = text === null ? [] : [{ text, l: 64, t: 100, r: 400, b: 120 }];
  const page = PdfPage.fromCells(512, 512, 1, cells); page.rotation = rotation;
  const regions = [{ label: 'formula', score: 0.95, l: 64, t: 100, r: 400, b: 120 }];
  const [nodes] = assemblePage(page, regions, [], [latex === null ? null : { kind: 'formula', latex }], null);
  stampPageNo(nodes, 448); const document = new DoclingDocument('formula-regression'); document.nodes = nodes;
  return document.exportToJsonValue();
}
test('detected formula retains type original text and provenance without transcription', () => {
  const raw = 'Pᵣ → [Pᵢ](pⱼ) ⟨f;c⟩ (2)', document = formulaJson(raw, null, 0), item = document.texts[0];
  assert.equal(item.label, 'formula'); assert.equal(item.text, ''); assert.equal(item.orig, raw); assert.equal(item.prov[0].page_no, 448n);
  assert.deepEqual(item.prov[0].charspan, [0n, 0n]); assert.deepEqual(item.prov[0].bbox, { l: 64, t: 412, r: 400, b: 392, coord_origin: 'BOTTOMLEFT' });
  assert.ok(!new TextDecoder().decode(encodeJsonValue(document)).includes('formula-not-decoded'));
});
test('detected formula with no extractable text still has locatable region', () => {
  const item = formulaJson(null, null, 0).texts[0]; assert.equal(item.label, 'formula'); assert.equal(item.orig, ''); assert.equal(item.prov[0].page_no, 448n); assert.equal(typeof item.prov[0].bbox.l, 'number');
});
test('transcribed formulas keep latex and original text', () => {
  const item = formulaJson('x²', 'x^2', 0).texts[0]; assert.equal(item.label, 'formula'); assert.equal(item.text, 'x^2'); assert.equal(item.orig, 'x²'); assert.deepEqual(item.prov[0].charspan, [0n, 3n]);
});
test('untranscribed formula geometry follows page rotation', () => {
  const item = formulaJson('x²', null, 90).texts[0]; assert.equal(item.label, 'formula'); assert.deepEqual(item.prov[0].bbox, { l: 391, t: 448, r: 411, b: 112, coord_origin: 'BOTTOMLEFT' });
});
