import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {test} from 'node:test';
import {Document, loadPdfDocument} from './object-parser.mts';

function makeDocument(): Document {
  const document = Document.withVersion('1.5');
  const pages = document.newObjectId();
  const resources = document.addObject({kind: 'dictionary', value: new Map()});
  const content = document.addObject({kind: 'stream', value: {dict: new Map(), content: Buffer.from('q 1 0 0 1 0 0 cm Q')}});
  const page = document.addObject({kind: 'dictionary', value: new Map([
    ['Type', {kind: 'name', value: Buffer.from('Page')}], ['Parent', {kind: 'reference', id: pages}],
    ['MediaBox', {kind: 'array', value: [0, 0, 200, 100].map(value => ({kind: 'integer', value: BigInt(value)}))}],
    ['Contents', {kind: 'reference', id: content}], ['Resources', {kind: 'reference', id: resources}],
  ])});
  document.objects.set(`${pages[0]}:${pages[1]}`, {id: pages, value: {kind: 'dictionary', value: new Map([
    ['Type', {kind: 'name', value: Buffer.from('Pages')}], ['Kids', {kind: 'array', value: [{kind: 'reference', id: page}]}],
    ['Count', {kind: 'integer', value: 1n}],
  ])}});
  const catalog = document.addObject({kind: 'dictionary', value: new Map([
    ['Type', {kind: 'name', value: Buffer.from('Catalog')}], ['Pages', {kind: 'reference', id: pages}],
  ])});
  document.trailer.set('Root', {kind: 'reference', id: catalog});
  return document;
}

test('round-trips a synthetic page tree and content stream', async () => {
  const source = makeDocument(), output: number[] = [];
  source.saveTo(output);
  const document = await loadPdfDocument(Uint8Array.from(output));
  assert.equal(document.getPages().size, 1);
  const page = [...document.getPages().values()][0];
  assert.ok(page !== undefined);
  assert.equal(Buffer.from(document.getPageContent(page)).toString(), 'q 1 0 0 1 0 0 cm Q');
  assert.deepEqual(document.decodeContent(document.getPageContent(page))?.operations.map(operation => operation.operator), ['q', 'cm', 'Q']);
});

test('decodes the original Flate stream boundary', () => {
  const document = Document.withVersion('1.5');
  const stream = {dict: new Map([['Filter', {kind: 'name', value: Buffer.from('FlateDecode')}]]), content: deflateSync(Buffer.from('payload'))};
  assert.equal(Buffer.from(document.decompressStream(stream)).toString(), 'payload');
});
