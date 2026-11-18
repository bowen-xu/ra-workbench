// Original render/function.rs test bodies, MIT © 2026 Artem Kustikov.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Function as PdfFunction} from '../../../src/engine/render/function.mts';
import {parsePostscript} from '../../../src/engine/render/function/postscript.mts';
function ps(source: string, inputs: number[], range: number[]): number[] {const program = parsePostscript(Buffer.from(source)); assert.ok(program !== null); return new PdfFunction({kind: 'PostScript', domain: [0, 1, 0, 1], range, program}).eval(inputs);}
test('postscript_calculator', () => {
  assert.deepEqual(ps('{ add 2 div }', [0.2, 0.6], [0, 1]), [0.4]); assert.deepEqual(ps('{ dup 0.5 gt { pop 1 } { pop 0 } ifelse }', [0.7], [0, 1]), [1]); assert.deepEqual(ps('{ dup 0.5 gt { pop 1 } { pop 0 } ifelse }', [0.2], [0, 1]), [0]); assert.deepEqual(ps('{ 1 exch sub }', [0.25], [0, 1]), [0.75]); assert.deepEqual(ps('{ 3 1 roll }', [0.1, 0.2, 0.3], [0, 1, 0, 1, 0, 1]), [0.3, 0.1, 0.2]);
});
test('exponential_and_stitching', () => {
  const f = new PdfFunction({kind: 'Exponential', domain: [0, 1], c0: [0, 0, 1], c1: [1, 0, 0], n: 1}); assert.deepEqual(f.eval([0.5]), [0.5, 0, 0.5]);
  const st = new PdfFunction({kind: 'Stitching', domain: [0, 1], functions: [new PdfFunction({kind: 'Exponential', domain: [0, 1], c0: [0], c1: [1], n: 1}), new PdfFunction({kind: 'Exponential', domain: [0, 1], c0: [1], c1: [0], n: 1})], bounds: [0.5], encode: [0, 1, 0, 1]});
  assert.ok(Math.abs(st.eval([0.25])[0] - 0.5) < 1e-9); assert.ok(Math.abs(st.eval([0.75])[0] - 0.5) < 1e-9); assert.ok(Math.abs(st.eval([0.5])[0] - 1) < 1e-9);
});
test('sampled_interpolates', () => {const f = new PdfFunction({kind: 'Sampled', domain: [0, 1], range: [0, 1], size: [3], bps: 8, encode: [0, 2], decode: [0, 1], samples: Uint8Array.of(0, 255, 0), count: 1}); assert.ok(Math.abs(f.eval([0.25])[0] - 0.5) < 0.01); assert.ok(Math.abs(f.eval([0.5])[0] - 1) < 0.01);});
