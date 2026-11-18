// Five original font/dotsection.rs tests, MIT © 2026 Artem Kustikov.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {strip, stripSfnt} from '../../../../src/engine/render/font/dotsection.mts'; import {font, fontWith, n, outline} from './dotsection-fixture.mts';
test('dotsection_stops_ttf_parser', () => {const data = font(); assert.equal(outline(data, 1)[0], false, 'the period fails before the fix'); assert.equal(outline(data, 2)[0], false, 'the i fails at its dot');});
test('stripped_font_draws_the_dots', () => {
  const data = font(), length = data.length; assert.equal(strip(data), 2, 'one in the period, one in the subroutine'); assert.equal(data.length, length, 'rewritten in place'); let [ok, bounds] = outline(data, 1); assert.ok(ok && bounds.count >= 4, 'period drawn'); assert.deepEqual([bounds.left, bounds.top, bounds.right, bounds.bottom], [87, 0, 191, 106]);
  [ok, bounds] = outline(data, 2); assert.ok(ok, 'i drawn'); assert.equal(bounds.bottom, 600); const again = Buffer.from(data); assert.equal(strip(data), 0); assert.deepEqual(data, again);
});
test('dotsection_with_operands_is_kept', () => {const data = fontWith(Buffer.from([n(5)[0], 12, 0])); assert.equal(strip(data), 1, "only the subroutine's"); let count = 0; for (let i = 0; i + 1 < data.length; i++) if (data[i] === 12 && data[i + 1] === 0) count++; assert.equal(count, 1);});
test('sfnt_cff_table_is_found', () => {const cff = font(), prefix = Buffer.alloc(28); prefix.write('OTTO', 0, 'ascii'); prefix.writeUInt16BE(1, 4); prefix.write('CFF ', 12, 'ascii'); prefix.writeUInt32BE(28, 20); prefix.writeUInt32BE(cff.length, 24); const sfnt = Buffer.concat([prefix, cff]); assert.equal(stripSfnt(sfnt), 2); for (let i = 28; i + 1 < sfnt.length; i++) assert.ok(!(sfnt[i] === 12 && sfnt[i + 1] === 0));});
test('garbage_is_left_alone', () => {const junk = Buffer.from([12, 0, 1, 2, 3, 4, 5]); assert.equal(strip(junk), 0); assert.deepEqual([...junk], [12, 0, 1, 2, 3, 4, 5]);});
