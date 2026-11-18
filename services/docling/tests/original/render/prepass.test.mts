// Original render/prepass.rs tests, MIT. Mature PDF parser constructor remains an explicit binding gate.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Document} from '../../../src/engine/pdf/object-parser.mts';
import {prepare, inlineIndex} from '../../../src/engine/render/prepass.mts';
const doc = () => Document.withVersion('1.5');
test('passes_plain_content_through_borrowed', () => {const c = Buffer.from('q 1 0 0 1 0 0 cm (BI ID EI d1) Tj Q'), p = prepare(c, doc(), null); assert.equal(p.content, c); assert.equal(p.inline.length, 0);});
test('rewrites_type3_operators', () => {
  let p = prepare(Buffer.from('1000 0 0 0 750 750 d1 0 0 750 750 re f'), doc(), null); assert.deepEqual(Buffer.from(p.content), Buffer.from('1000 0 0 0 750 750 dOne 0 0 750 750 re f'));
  p = prepare(Buffer.from('1000 0 d0\n'), doc(), null); assert.deepEqual(Buffer.from(p.content), Buffer.from('1000 0 dZero\n')); const c = Buffer.from('(d1) Tj /d1 gs xd1 cm'); p = prepare(c, doc(), null); assert.equal(p.content, c);
});
test('cuts_inline_images_by_length', () => {
  const c = Buffer.concat([Buffer.from('q BI /W 2 /H 1 /CS /G /BPC 8 ID '), Buffer.from('EI'), Buffer.from(' EI Q')]), d = doc(), p = prepare(c, d, null);
  assert.deepEqual(Buffer.from(p.content), Buffer.from('q  /I0 BIX  Q')); assert.equal(p.inline.length, 1); assert.deepEqual(Buffer.from(p.inline[0].content), Buffer.from('EI')); assert.deepEqual(p.inline[0].dict.get('W'), {kind: 'integer', value: 2n});
  const ops = d.decodeContent(p.content); assert.ok(ops !== null); assert.deepEqual(ops.operations.map(operation => operation.operator), ['q', 'BIX', 'Q']); assert.equal(inlineIndex(ops.operations[1].operands[0]), 0);
});
test('cuts_filtered_inline_images_at_the_delimiter', () => {
  const c = Buffer.from('BI /W 4 /H 4 /CS /RGB /BPC 8 /F /AHx ID\n00ff00 ff0000 >\nEI\n0 g 0 0 1 1 re f'), d = doc(), p = prepare(c, d, null); assert.equal(p.inline.length, 1); assert.deepEqual(Buffer.from(p.inline[0].content), Buffer.from('00ff00 ff0000 >')); const ops = d.decodeContent(p.content); assert.ok(ops !== null); assert.deepEqual(ops.operations.map(operation => operation.operator), ['BIX', 'g', 're', 'f']);
});
test('indexed_and_mask_headers_count_one_component', () => {
  const d = doc(); let c = Buffer.concat([Buffer.from('BI /W 8 /H 1 /IM true /D [1 0] ID '), Buffer.from([0xaa]), Buffer.from(' EI')]), p = prepare(c, d, null); assert.equal(p.inline.length, 1); assert.deepEqual(Buffer.from(p.inline[0].content), Buffer.from([0xaa]));
  c = Buffer.concat([Buffer.from('BI /W 2 /H 1 /BPC 8 /CS [/I /RGB 1 <000000ffffff>] ID '), Buffer.from([0, 1]), Buffer.from(' EI ')]); p = prepare(c, d, null); assert.equal(p.inline.length, 1); assert.deepEqual(Buffer.from(p.inline[0].content), Buffer.from([0, 1]));
});
