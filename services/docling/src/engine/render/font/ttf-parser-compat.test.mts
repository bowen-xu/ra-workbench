import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {Face} from './ttf-parser-compat.mts';

test('fontkit adapter rejects malformed font bytes without inventing a face', () => {
  assert.equal(Face.parse(Uint8Array.of(0, 1, 2, 3)), null);
});

test('fontkit adapter selects a real face from macOS TTC collections', {skip: process.platform !== 'darwin'}, () => {
  const candidates = ['/System/Library/Fonts/HelveticaNeue.ttc', '/System/Library/Fonts/AppleSDGothicNeo.ttc'];
  const path = candidates.find(existsSync);
  assert.ok(path !== undefined, 'macOS system TTC fixture is unavailable');
  const face = Face.parse(readFileSync(path));
  assert.ok(face);
  assert.ok(face.numberOfGlyphs() > 0);
  assert.ok(face.unitsPerEm() > 0);
  assert.ok(face.glyphIndex('A') !== null);
});

test('fontkit adapter retains platform cmap lookups for symbol and CJK faces', {skip: process.platform !== 'darwin'}, () => {
  const symbolPath = '/System/Library/Fonts/Symbol.ttf';
  const cjkPath = '/System/Library/Fonts/AppleSDGothicNeo.ttc';
  assert.ok(existsSync(symbolPath));
  assert.ok(existsSync(cjkPath));
  const symbol = Face.parse(readFileSync(symbolPath));
  const cjk = Face.parse(readFileSync(cjkPath));
  assert.ok(symbol?.tables().cmap?.subtables.some(table => table.glyphIndex(0x41) !== null));
  assert.ok(cjk?.tables().cmap?.subtables.some(table => table.glyphIndex(0x4e00) !== null));
});
