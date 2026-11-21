import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {decode} from '../../../src/engine/render/jpx.mts';

const fixture = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(new URL(`./fixtures/jpx/${name}`, import.meta.url)));

test('jpx adapter decodes grayscale JP2 pixels', async () => {
  const image = decode(await fixture('gray_12x9.jp2'), false, null, 1);
  assert.deepEqual([image.width, image.height, image.ncomp, image.color], [12, 9, 1, 'Gray']);
  assert.equal(image.alpha, null);
  assert.deepEqual(Array.from(image.data.slice(0, 12)), [0, 21, 42, 63, 84, 105, 126, 147, 168, 189, 210, 231]);
});

test('jpx adapter separates inline RGB alpha', async () => {
  const image = decode(await fixture('rgba_8x6.jp2'), false, null, 3);
  assert.deepEqual([image.width, image.height, image.ncomp, image.color], [8, 6, 3, 'Rgb']);
  assert.ok(image.alpha);
  assert.deepEqual(Array.from(image.data.slice(0, 6)), [0, 0, 128, 32, 0, 128]);
  assert.deepEqual(Array.from(image.alpha.slice(0, 4)), [0, 36, 72, 108]);
});

test('jpx adapter honors per-axis reduction targets', async () => {
  const image = decode(await fixture('gray_12x9.j2k'), false, [6, 4], 1);
  assert.deepEqual([image.width, image.height, image.data.length], [6, 4, 24]);
  assert.deepEqual(Array.from(image.data.slice(0, 6)), [0, 42, 84, 126, 168, 210]);
});
