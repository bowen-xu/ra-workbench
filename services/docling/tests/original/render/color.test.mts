// Original docling-pdf render/color.rs tests, MIT © 2026 Artem Kustikov. See THIRD_PARTY_NOTICES.md.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {cmykToRgb, labToRgb, toU8} from '../../../src/engine/render/color.mts';
test('cmyk_black_is_docling_parses_warm_black', () => {
  const k = cmykToRgb(0, 0, 0, 1); assert.deepEqual(k.map(toU8), [35, 31, 32]); const w = cmykToRgb(0, 0, 0, 0); assert.deepEqual(w.map(toU8), [255, 255, 255]); const c = cmykToRgb(1, 0, 0, 0); assert.ok(c[2] > c[0], `cyan is blue-ish: ${c}`);
});
test('lab_white_and_black', () => {const w = labToRgb(100, 0, 0, [0.9505, 1, 1.089]); assert.ok(w.every(value => value > 0.97), `${w}`); const k = labToRgb(0, 0, 0, [0.9505, 1, 1.089]); assert.ok(k.every(value => value < 0.02), `${k}`);});
