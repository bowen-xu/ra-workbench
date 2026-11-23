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

test('loads PDF 1.7 cross-reference and object streams', async () => {
  const page = '<< /Type /Page /Parent 1 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>';
  const pages = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  const catalog = '<< /Type /Catalog /Pages 1 0 R >>';
  const header = `1 0 2 ${pages.length + 1} 3 ${pages.length + 1 + catalog.length + 1}`;
  const objectStream = `${header}\n${pages}\n${catalog}\n${page}`;
  const content = 'q 1 0 0 1 0 0 cm Q';
  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  const offsets = new Map<number, number>();
  const objectStreamBytes = deflateSync(Buffer.from(objectStream));
  const append = (object: number, body: Buffer): void => { offsets.set(object, Buffer.concat(chunks).length); chunks.push(Buffer.from(`${object} 0 obj\n`), body, Buffer.from('\nendobj\n')); };
  append(4, Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  append(5, Buffer.concat([Buffer.from(`<< /Type /ObjStm /N 3 /First ${header.length + 1} /Filter /FlateDecode /Length ${objectStreamBytes.length} >>\nstream\n`), objectStreamBytes, Buffer.from('\nendstream')]));
  const xrefOffset = Buffer.concat(chunks).length;
  const entry = (type: number, field1: number, field2: number): Buffer => Buffer.from([type, field1 >>> 24, field1 >>> 16, field1 >>> 8, field1, field2 >>> 8, field2]);
  const xref = Buffer.concat([entry(0, 0, 65535), entry(2, 5, 0), entry(2, 5, 1), entry(2, 5, 2), entry(1, offsets.get(4)!, 0), entry(1, offsets.get(5)!, 0), entry(1, xrefOffset, 0)]);
  const encoded = deflateSync(xref);
  chunks.push(Buffer.from(`6 0 obj\n<< /Type /XRef /Size 7 /Root 2 0 R /W [1 4 2] /Filter /FlateDecode /Length ${encoded.length} >>\nstream\n`), encoded, Buffer.from(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`));
  const document = await loadPdfDocument(new Uint8Array(Buffer.concat(chunks)));
  assert.equal(document.getPages().size, 1);
  const id = [...document.getPages().values()][0];
  assert.ok(id !== undefined);
  assert.equal(Buffer.from(document.getPageContent(id)).toString(), content);
});
