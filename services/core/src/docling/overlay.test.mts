import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPageOverlay } from './overlay.mts';
import type { DoclingOverlayRect, DoclingParseRunDetail, JsonValue } from './model.mts';

function run(jsonContent: JsonValue): DoclingParseRunDetail {
  return { id: 'run-1', itemId: 'paper-1', attachmentId: 'att-1', contentSha256: 'a'.repeat(64),
    serviceBaseUrl: 'http://127.0.0.1:5001', doclingStatus: 'success', parseStatus: 'success',
    errorMessage: null, processingTimeSeconds: null, createdAt: '2026-08-09T00:00:00.000Z',
    finishedAt: '2026-08-09T00:00:00.000Z', jsonContent, rawResponse: { status: 'success' } };
}
function close(actual: DoclingOverlayRect | undefined, expected: DoclingOverlayRect): void {
  assert.ok(actual);
  for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(actual[key] - expected[key]) < 0.000_001);
}
test('builds page overlay from text table and picture provenance', () => {
  const overlay = buildPageOverlay(run({
    pages: { '1': { page_no: 1n, size: { width: 200, height: 400 } } },
    texts: [{ self_ref: '#/texts/0', label: 'paragraph', text: '  A paragraph   with spaces. ',
      prov: [{ page_no: 1n, bbox: { l: 20, t: 40, r: 120, b: 80, coord_origin: 'TOPLEFT' }, charspan: [0, 10] }] }],
    tables: [{ self_ref: '#/tables/0', label: 'table', prov: [{ page_no: 1n,
      bbox: { l: 10, t: 100, r: 190, b: 180, coord_origin: 'TOPLEFT' }, charspan: [0, 1] }] }],
    pictures: [{ self_ref: '#/pictures/0', label: 'picture', prov: [{ page_no: 1n,
      bbox: { l: 50, t: 200, r: 150, b: 300, coord_origin: 'TOPLEFT' }, charspan: [0, 1] }] }],
  }), 'att-1', 0);
  assert.deepEqual(overlay.pageSize, { width: 200, height: 400 });
  assert.equal(overlay.items.length, 3); assert.equal(overlay.items[0]?.textPreview, 'A paragraph with spaces.');
  close(overlay.items[0]?.regions[0]?.rect, { x: 0.1, y: 0.1, width: 0.5, height: 0.1 });
});
test('converts bottom left coordinates to top left normalized rects', () => {
  const overlay = buildPageOverlay(run({ pages: [{ page_no: 1n, size: { width: 200, height: 400 } }],
    texts: [{ self_ref: '#/texts/0', text: 'bottom-left', prov: [{ page_no: 1n,
      bbox: { l: 20, t: 40, r: 120, b: 80, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 10] }] }],
  }), 'att-1', 0);
  close(overlay.items[0]?.regions[0]?.rect, { x: 0.1, y: 0.8, width: 0.5, height: 0.1 });
});
test('merged paragraph is locatable on each page and column', () => {
  const parsed = run({ pages: {
    '447': { page_no: 447n, size: { width: 512, height: 768 } },
    '448': { page_no: 448n, size: { width: 512, height: 768 } },
  }, texts: [{ self_ref: '#/texts/0', label: 'text', text: 'continued paragraph', prov: [
    { page_no: 447n, charspan: [0, 4], bbox: { l: 40, t: 650, r: 460, b: 680, coord_origin: 'TOPLEFT' } },
    { page_no: 448n, charspan: [5, 10], bbox: { l: 32, t: 30, r: 220, b: 60, coord_origin: 'TOPLEFT' } },
    { page_no: 448n, charspan: [11, 19], bbox: { l: 280, t: 30, r: 480, b: 60, coord_origin: 'TOPLEFT' } },
  ] }] });
  const previous = buildPageOverlay(parsed, 'att-1', 446), current = buildPageOverlay(parsed, 'att-1', 447);
  assert.equal(previous.items.length, 1); assert.equal(current.items.length, 1);
  assert.equal(previous.items[0]?.regions.length, 1); assert.equal(current.items[0]?.regions.length, 2);
  assert.equal(previous.items[0]?.rawRef, current.items[0]?.rawRef);
  close(current.items[0]?.regions[1]?.rect, { x: 280 / 512, y: 30 / 768, width: 200 / 512, height: 30 / 768 });
});
test('untranscribed formulas keep overlay regions even without text', () => {
  for (const original of ['x²', '']) {
    const overlay = buildPageOverlay(run({ pages: { '448': { page_no: 448n, size: { width: 512, height: 512 } } },
      texts: [{ self_ref: '#/texts/0', label: 'formula', text: '', orig: original,
        prov: [{ page_no: 448n, charspan: [0, 0], bbox: { l: 64, t: 412, r: 400, b: 392, coord_origin: 'BOTTOMLEFT' } }] }],
    }), 'att-1', 447);
    assert.equal(overlay.items.length, 1); assert.equal(overlay.items[0]?.kind, 'formula');
    assert.equal(overlay.items[0]?.regions[0]?.pageIndex, 447);
    close(overlay.items[0]?.regions[0]?.rect, { x: 0.125, y: 100 / 512, width: 336 / 512, height: 20 / 512 });
  }
});
test('skips items without page size or valid provenance', () => {
  const overlay = buildPageOverlay(run({ pages: { '1': { page_no: 1n, size: { width: 0, height: 400 } } },
    texts: [{ self_ref: '#/texts/0', text: 'invalid', prov: [{ page_no: 1n, bbox: { l: 20, t: 40, r: 120, b: 80 }, charspan: [0, 10] }] }],
  }), 'att-1', 0);
  assert.equal(overlay.pageSize, null); assert.deepEqual(overlay.items, []);
});
