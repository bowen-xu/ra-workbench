/** Original assembly regressions consume the complete original engine adapter. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { DoclingDocument, PdfPage, assemblePage, mergeContinuations, stampPageNo } from '../engine/assembly.mts';
type Box = readonly [number, number, number, number];
function page(number: number, parts: readonly (readonly [string, Box])[], rotation: number) {
  const cells = parts.map(([text, [l, t, r, b]]) => ({ text, l, t, r, b })); const page = PdfPage.fromCells(512, 768, 1, cells); page.rotation = rotation;
  const regions = parts.map(([, [l, t, r, b]]) => ({ label: 'text', score: 0.99, l, t, r, b }));
  const [nodes] = assemblePage(page, regions, [], [], null); stampPageNo(nodes, number); return nodes;
}
function document(nodes: ReturnType<typeof page>) { mergeContinuations(nodes); const document = new DoclingDocument('text-provenance'); document.nodes = nodes; return document; }
function assertFragment(item: { prov: { page_no: bigint; bbox: unknown; charspan: readonly bigint[] }[] }, index: number, page: number, bbox: Box, span: readonly [bigint, bigint]): void {
  const prov = item.prov[index]; assert.ok(prov); assert.equal(prov.page_no, BigInt(page));
  assert.deepEqual(prov.bbox, { l: bbox[0], t: bbox[1], r: bbox[2], b: bbox[3], coord_origin: 'TOPLEFT' }); assert.deepEqual(prov.charspan, span);
}
test('cross page continuation keeps each page box and Unicode character range', async () => {
  const first = '定义 x_α & an', second = 'anonymous instance', third = 'together with its type.';
  const nodes = [...page(447, [[first, [40, 650, 460, 680]]], 0), ...page(448, [[second, [40, 30, 460, 60]]], 0), ...page(449, [[third, [40, 20, 460, 50]]], 0)];
  const assembled = document(nodes), result = assembled.exportToJsonValue(), item = result.texts[0]; assert.equal(result.texts.length, 1);
  assert.equal(item.text, `${first} ${second} ${third}`); assert.equal(item.orig, item.text); assert.equal(item.prov.length, 3);
  const a = Array.from(first).length, b = a + 1 + Array.from(second).length;
  assertFragment(item, 0, 447, [40, 650, 460, 680], [0n, BigInt(a)]); assertFragment(item, 1, 448, [40, 30, 460, 60], [BigInt(a + 1), BigInt(b)]); assertFragment(item, 2, 449, [40, 20, 460, 50], [BigInt(b + 1), BigInt(b + 1 + Array.from(third).length)]);
  const chunks: Uint8Array[] = []; await assembled.writeJson((chunk: Uint8Array) => { chunks.push(chunk); }); assert.deepEqual(decodeJsonValue(Buffer.concat(chunks)), result);
  assert.equal(assembled.exportToMarkdown().split(second).length - 1, 1); assert.ok(assembled.exportToDoclang().includes('<location'));
});
test('same page column merge keeps separate boxes', () => {
  const result = document(page(448, [['An instance of', [32, 100, 220, 130]], ['the current layer.', [280, 100, 480, 130]]], 0)).exportToJsonValue();
  assert.equal(result.texts.length, 1); const item = result.texts[0]; assert.equal(item.text, 'An instance of the current layer.'); assert.equal(item.prov.length, 2);
  assertFragment(item, 0, 448, [32, 100, 220, 130], [0n, 14n]); assertFragment(item, 1, 448, [280, 100, 480, 130], [15n, 33n]);
});
test('column merge then page merge retains all fragments', () => {
  const result = document([...page(447, [['An instance of', [32, 100, 220, 130]], ['the current', [280, 100, 480, 130]]], 0), ...page(448, [['layer.', [40, 30, 460, 60]]], 0)]).exportToJsonValue(), item = result.texts[0];
  assert.equal(item.text, 'An instance of the current layer.'); assert.equal(item.prov.length, 3); assertFragment(item, 1, 447, [280, 100, 480, 130], [15n, 26n]); assertFragment(item, 2, 448, [40, 30, 460, 60], [27n, 33n]);
});
test('dehyphenation adjusts spans instead of covering removed character', () => {
  const result = document([...page(1, [['中文 vocab-', [40, 650, 460, 680]]], 0), ...page(2, [['ulary β.', [40, 30, 460, 60]]], 0)]).exportToJsonValue(), item = result.texts[0];
  assert.equal(item.text, '中文 vocabulary β.'); assertFragment(item, 0, 1, [40, 650, 460, 680], [0n, 8n]); assertFragment(item, 1, 2, [40, 30, 460, 60], [8n, 16n]);
});
test('rotated non square pages keep every fragment in display coordinates', () => {
  const result = document(page(448, [['An instance of', [32, 100, 220, 130]], ['the current layer.', [280, 100, 480, 130]]], 90)).exportToJsonValue();
  assert.deepEqual(result.pages['448'].size, { width: 768, height: 512 }); const item = result.texts[0];
  assertFragment(item, 0, 448, [638, 32, 668, 220], [0n, 14n]); assertFragment(item, 1, 448, [638, 280, 668, 480], [15n, 33n]);
});
test('complete sentences stay separate and single fragments remain locatable', () => {
  const result = document([...page(1, [['First sentence.', [40, 650, 460, 680]]], 0), ...page(2, [['another sentence.', [40, 30, 460, 60]]], 0)]).exportToJsonValue();
  assert.equal(result.texts.length, 2); assertFragment(result.texts[1], 0, 2, [40, 30, 460, 60], [0n, 17n]);
});
