import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {test} from 'node:test';
import {encode} from 'fast-png';
import sharp from 'sharp';
import {openImageReader} from './engine/platform/image-reader.mts';
import {openGzipTar} from './engine/platform/tar-reader.mts';
import {openHeif} from './engine/platform/heif.mts';
import {resizeCatmullRomSimd} from './engine/platform/fast-image-resize.mts';
import {resizeCatmullRom} from './engine/resample.mts';
import {buildFeatures} from './engine/platform/build-features.mts';
import {prefersFp32} from './engine/platform/onnx-provider.mts';

function tarFile(name: string, content: Uint8Array): Uint8Array {
  const header = new Uint8Array(512); header.set(Buffer.from(name, 'utf8'), 0); header.set(Buffer.from(content.length.toString(8).padStart(11, '0') + '\0'), 124); header[156] = 48;
  const body = new Uint8Array(Math.ceil(content.length / 512) * 512); body.set(content); const archive = new Uint8Array(1024 + body.length); archive.set(header); archive.set(body, 512); return archive;
}

test('PNG platform reader returns owned RGB pixels', async () => {
  const png = encode({width: 1, height: 1, channels: 3, depth: 8, data: Uint8Array.from([255, 0, 0])});
  const reader = await openImageReader(png, {maxImageWidth: 2, maxImageHeight: 2});
  const decoder = await reader.intoDecoder(), image = await decoder.decode(), rgb = await image.intoRgb8();
  assert.deepEqual([...rgb.data], [255, 0, 0]); await image.close(); await decoder.close(); await reader.close();
});

test('generic platform reader decodes JPEG through the pinned image adapter', async () => {
  const jpeg = await sharp({create: {width: 2, height: 1, channels: 3, background: {r: 12, g: 34, b: 56}}}).jpeg().toBuffer();
  const reader = await openImageReader(jpeg, {guessFormat: true, maxImageWidth: 2, maxImageHeight: 2, maxAlloc: 1024});
  const decoder = await reader.intoDecoder(), image = await decoder.decode(), rgb = await image.intoRgb8();
  assert.equal(rgb.width, 2); assert.equal(rgb.height, 1); assert.equal(rgb.data.length, 6);
  await image.close(); await decoder.close(); await reader.close();
});

test('gzip-tar adapter exposes regular entries and owned bytes', async () => {
  const content = Buffer.from('hocr'); let found = '';
  for await (const entry of openGzipTar(gzipSync(tarFile('page.html', content)))) {found = `${await entry.path()}:${Buffer.from(await entry.readAll()).toString()}`;}
  assert.equal(found, 'page.html:hocr');
});

test('HEIF adapter keeps the context and decoded RGB image owners explicit', async () => {
  const avif = await sharp({create: {width: 2, height: 1, channels: 3, background: {r: 12, g: 34, b: 56}}}).avif().toBuffer();
  const context = await openHeif(avif), handle = await context.primaryImageHandle();
  assert.deepEqual(handle, {width: 2, height: 1});
  const image = await context.decode(handle, {colourSpace: 'rgb', chroma: 'rgb'});
  assert.equal(image.width, 2); assert.equal(image.height, 1); assert.equal(image.interleaved?.data.length, 6);
  await image.close(); await context.close(); await assert.rejects(() => context.primaryImageHandle(), /closed/);
});

test('portable Catmull-Rom adapter preserves the reference pixel contract', () => {
  const source = {width: 2, height: 2, data: Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255])};
  assert.deepEqual(resizeCatmullRomSimd(source, 3, 3), resizeCatmullRom(source, 3, 3));
});

test('Docling selects the pinned HEIF and FP32 provider features', () => {
  assert.equal(buildFeatures.heif, true); assert.equal(prefersFp32(), true);
});
