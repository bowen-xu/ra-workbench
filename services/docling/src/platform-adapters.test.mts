import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {test} from 'node:test';
import {encode} from 'fast-png';
import {openImageReader} from './engine/platform/image-reader.mts';
import {openGzipTar} from './engine/platform/tar-reader.mts';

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

test('gzip-tar adapter exposes regular entries and owned bytes', async () => {
  const content = Buffer.from('hocr'); let found = '';
  for await (const entry of openGzipTar(gzipSync(tarFile('page.html', content)))) {found = `${await entry.path()}:${Buffer.from(await entry.readAll()).toString()}`;}
  assert.equal(found, 'page.html:hocr');
});
