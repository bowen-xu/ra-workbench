/**
 * Small, deterministic PDF object owner used by the migrated text/render path.
 *
 * The Rust implementation used lopdf's object table.  Keeping the same decoded
 * object boundary here lets the rest of the port stay independent of a second
 * PDF representation.  This parser intentionally handles the PDF objects and
 * stream filters consumed by the migrated engine.  The original implementation
 * also accepts PDF 1.5+ cross-reference and object streams; those are decoded
 * here instead of being silently treated as an empty page tree.
 */
import {inflateSync} from 'node:zlib';
import type {
  Content, ObjectId, Operation, PdfDictionary, PdfDocument, PdfObject, PdfStream,
} from './object-model.mts';
import {idKey} from './object-model.mts';

const decoder = new TextDecoder('latin1');
const white = (value: number | undefined): boolean => value === 0 || value === 9 || value === 10 || value === 12 || value === 13 || value === 32;
const delimiter = (value: number | undefined): boolean => value === undefined || white(value) || '()<>[]{}/%'.includes(String.fromCharCode(value));

/** PDF syntax strings in this owner are byte-oriented, not UTF-8 text. */
function bytes(value: string): Uint8Array { return Uint8Array.from(value, character => character.charCodeAt(0) & 255); }
function latin(value: Uint8Array): string { return decoder.decode(value); }
function asName(value: Uint8Array): string { return latin(value); }
function escapedName(value: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '#') { out.push(value.charCodeAt(i) & 255); continue; }
    const hex = value.slice(i + 1, i + 3);
    if (/^[0-9a-f]{2}$/iu.test(hex)) { out.push(Number.parseInt(hex, 16)); i += 2; }
    else out.push(35);
  }
  return Uint8Array.from(out);
}

class Cursor {
  readonly data: Uint8Array;
  position: number;
  constructor(data: Uint8Array, position = 0) { this.data = data; this.position = position; }
  skip(): void {
    while (this.position < this.data.length) {
      if (white(this.data[this.position])) { this.position++; continue; }
      if (this.data[this.position] !== 37) return;
      while (this.position < this.data.length && this.data[this.position] !== 10 && this.data[this.position] !== 13) this.position++;
    }
  }
  word(): string {
    this.skip(); const start = this.position;
    while (this.position < this.data.length && !delimiter(this.data[this.position])) this.position++;
    return latin(this.data.subarray(start, this.position));
  }
  take(count: number): Uint8Array {
    const value = this.data.subarray(this.position, this.position + count); this.position += count; return value;
  }
}

function literalString(cursor: Cursor): PdfObject {
  cursor.position++; const out: number[] = [], data = cursor.data; let depth = 1;
  while (cursor.position < data.length && depth > 0) {
    const value = data[cursor.position++];
    if (value === 92) {
      const escaped = data[cursor.position++];
      if (escaped === 110) out.push(10);
      else if (escaped === 114) out.push(13);
      else if (escaped === 116) out.push(9);
      else if (escaped === 98) out.push(8);
      else if (escaped === 102) out.push(12);
      else if (escaped === 10) continue;
      else if (escaped === 13) { if (data[cursor.position] === 10) cursor.position++; }
      else if (escaped !== undefined && escaped >= 48 && escaped <= 55) {
        let octal = escaped - 48;
        for (let i = 0; i < 2; i++) {
          const next = data[cursor.position]; if (next === undefined || next < 48 || next > 55) break;
          octal = octal * 8 + next - 48; cursor.position++;
        }
        out.push(octal & 255);
      } else if (escaped !== undefined) out.push(escaped);
      continue;
    }
    if (value === 40) depth++;
    else if (value === 41) { depth--; if (depth === 0) break; }
    if (value !== undefined) out.push(value);
  }
  return {kind: 'string', value: Uint8Array.from(out), format: 'literal'};
}

function hexString(cursor: Cursor): PdfObject {
  cursor.position++; const out: number[] = [], data = cursor.data; let high: number | null = null;
  while (cursor.position < data.length) {
    const value = data[cursor.position++]; if (value === undefined || value === 62) break;
    if (white(value)) continue;
    const text = String.fromCharCode(value);
    if (!/^[0-9a-f]$/iu.test(text)) continue;
    const digit = Number.parseInt(text, 16);
    if (high === null) high = digit; else { out.push((high << 4) | digit); high = null; }
  }
  if (high !== null) out.push(high << 4);
  return {kind: 'string', value: Uint8Array.from(out), format: 'hexadecimal'};
}

function numberToken(word: string): PdfObject | null {
  if (/^[+-]?\d+$/u.test(word)) return {kind: 'integer', value: BigInt(word)};
  if (/^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(word)) return {kind: 'real', value: Math.fround(Number(word))};
  return null;
}

function parseValue(cursor: Cursor): PdfObject | null {
  cursor.skip(); const value = cursor.data[cursor.position];
  if (value === undefined) return null;
  if (value === 40) return literalString(cursor);
  if (value === 60 && cursor.data[cursor.position + 1] !== 60) return hexString(cursor);
  if (value === 47) {
    cursor.position++; const start = cursor.position;
    while (cursor.position < cursor.data.length && !delimiter(cursor.data[cursor.position])) cursor.position++;
    return {kind: 'name', value: escapedName(latin(cursor.data.subarray(start, cursor.position)))};
  }
  if (value === 91) {
    cursor.position++; const items: PdfObject[] = [];
    while (true) { cursor.skip(); if (cursor.data[cursor.position] === 93) { cursor.position++; break; } const item = parseReferenceAware(cursor); if (item === null) break; items.push(item); }
    return {kind: 'array', value: items};
  }
  if (value === 60 && cursor.data[cursor.position + 1] === 60) {
    cursor.position += 2; const fields = new Map<string, PdfObject>();
    while (true) {
      cursor.skip(); if (cursor.data[cursor.position] === 62 && cursor.data[cursor.position + 1] === 62) { cursor.position += 2; break; }
      const key = parseValue(cursor); if (key?.kind !== 'name') break;
      const item = parseReferenceAware(cursor); if (item === null) break; fields.set(asName(key.value), item);
    }
    return {kind: 'dictionary', value: fields};
  }
  const word = cursor.word();
  if (word === 'true') return {kind: 'boolean', value: true};
  if (word === 'false') return {kind: 'boolean', value: false};
  if (word === 'null') return {kind: 'null'};
  return numberToken(word);
}

function parseReferenceAware(cursor: Cursor): PdfObject | null {
  const start = cursor.position; const first = parseValue(cursor);
  if (first?.kind !== 'integer') return first;
  const afterFirst = cursor.position; cursor.skip(); const secondStart = cursor.position; const second = parseValue(cursor);
  if (second?.kind === 'integer') {
    cursor.skip(); const marker = cursor.word();
    if (marker === 'R') return {kind: 'reference', id: [Number(first.value), Number(second.value)]};
  }
  cursor.position = afterFirst; return first;
}

function parseObject(cursor: Cursor): PdfObject | null {
  return parseReferenceAware(cursor);
}

function streamAfterDictionary(cursor: Cursor, dictionary: PdfDictionary): PdfObject | null {
  const saved = cursor.position; cursor.skip();
  if (cursor.data[cursor.position] !== 115 || latin(cursor.data.subarray(cursor.position, cursor.position + 6)) !== 'stream') { cursor.position = saved; return null; }
  cursor.position += 6; if (cursor.data[cursor.position] === 13) cursor.position++; if (cursor.data[cursor.position] === 10) cursor.position++;
  const length = dictionary.get('Length'); let count: number | null = null;
  if (length?.kind === 'integer' && length.value >= 0n && length.value <= BigInt(cursor.data.length - cursor.position)) count = Number(length.value);
  if (count === null) {
    const marker = bytes('endstream'); const index = indexOf(cursor.data, marker, cursor.position); if (index < 0) return null;
    count = index - cursor.position;
  }
  const content = cursor.take(count); const end = bytes('endstream'); const index = indexOf(cursor.data, end, cursor.position);
  if (index >= 0) cursor.position = index + end.length;
  return {kind: 'stream', value: {dict: dictionary, content: content.slice()}};
}

function indexOf(haystack: Uint8Array, needle: Uint8Array, start: number): number {
  outer: for (let i = start; i + needle.length <= haystack.length; i++) { for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer; return i; }
  return -1;
}

function integer(value: PdfObject | undefined): number | null {
  if (value?.kind !== 'integer' || value.value < BigInt(Number.MIN_SAFE_INTEGER) || value.value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(value.value);
}
function integers(value: PdfObject | undefined): number[] | null {
  if (value?.kind !== 'array') return null;
  const output: number[] = [];
  for (const item of value.value) { const number = integer(item); if (number === null) return null; output.push(number); }
  return output;
}

function decodeFilters(dictionary: PdfDictionary, source: Uint8Array): Uint8Array | null {
  try {
    let data = new Uint8Array(source);
    const raw = dictionary.get('Filter');
    const filters = raw?.kind === 'name' ? [asName(raw.value)] : raw?.kind === 'array' ? raw.value.flatMap(item => item.kind === 'name' ? [asName(item.value)] : []) : [];
    for (const filter of filters) {
      if (filter === 'FlateDecode' || filter === 'Fl') data = Uint8Array.from(inflateSync(data));
      else if (filter === 'ASCIIHexDecode' || filter === 'AHx') data = new Uint8Array(asciiHex(data));
      else if (filter === 'ASCII85Decode' || filter === 'A85') data = new Uint8Array(ascii85(data));
      else if (filter === 'RunLengthDecode' || filter === 'RL') data = new Uint8Array(runLength(data));
      else return null;
    }
    return data;
  } catch { return null; }
}

function lastIndexOf(haystack: Uint8Array, needle: Uint8Array): number {
  let result = -1;
  for (let cursor = 0; cursor <= haystack.length - needle.length;) {
    const found = indexOf(haystack, needle, cursor); if (found < 0) break;
    result = found; cursor = found + 1;
  }
  return result;
}

function startXref(data: Uint8Array): number | null {
  const marker = bytes('startxref'), position = lastIndexOf(data, marker); if (position < 0) return null;
  const cursor = new Cursor(data, position + marker.length), token = cursor.word(), value = Number(token);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseIndirectObjectAt(data: Uint8Array, offset: number): {id: ObjectId; value: PdfObject} | null {
  if (offset < 0 || offset >= data.length) return null;
  const cursor = new Cursor(data, offset), object = Number(cursor.word()), generation = Number(cursor.word());
  if (!Number.isSafeInteger(object) || !Number.isSafeInteger(generation) || cursor.word() !== 'obj') return null;
  const [value] = parseObjectBody(data, cursor.position); return value === null ? null : {id: [object, generation], value};
}

function readBigEndian(data: Uint8Array, position: number, width: number): number | null {
  if (width === 0) return 0; if (width > 6 || position < 0 || position + width > data.length) return null;
  let value = 0; for (let index = 0; index < width; index++) value = value * 256 + data[position + index]!;
  return Number.isSafeInteger(value) ? value : null;
}

function objectStreamObjects(stream: PdfStream): Map<number, PdfObject> | null {
  const decoded = decodeFilters(stream.dict, stream.content), count = integer(stream.dict.get('N')), first = integer(stream.dict.get('First'));
  if (decoded === null || count === null || first === null || count < 0 || first < 0) return null;
  const cursor = new Cursor(decoded), headers: Array<[number, number]> = [];
  for (let index = 0; index < count; index++) {
    const object = Number(cursor.word()), offset = Number(cursor.word());
    if (!Number.isSafeInteger(object) || !Number.isSafeInteger(offset) || offset < 0) return null;
    headers.push([object, offset]);
  }
  const output = new Map<number, PdfObject>();
  for (const [index, [, offset]] of headers.entries()) { const [value] = parseObjectBody(decoded, first + offset); if (value !== null) output.set(index, value); }
  return output;
}

/** Decode a PDF 1.5 cross-reference stream and its compressed object streams. */
function parseXrefStream(data: Uint8Array, objects: Map<string, {id: ObjectId; value: PdfObject}>): PdfDictionary | null {
  const offset = startXref(data), indirect = offset === null ? null : parseIndirectObjectAt(data, offset);
  if (indirect?.value.kind !== 'stream') return null;
  const dictionary = indirect.value.value.dict, decoded = decodeFilters(dictionary, indirect.value.value.content), widths = integers(dictionary.get('W'));
  const size = integer(dictionary.get('Size')); if (decoded === null || widths === null || widths.length !== 3 || size === null || size < 0) return null;
  const index = integers(dictionary.get('Index')) ?? [0, size]; if (index.length % 2 !== 0) return null;
  let position = 0; const compressed = new Map<number, Map<number, PdfObject>>();
  for (let range = 0; range < index.length; range += 2) {
    const first = index[range]!, count = index[range + 1]!; if (first < 0 || count < 0 || first + count > size) return null;
    for (let entry = 0; entry < count; entry++) {
      const type = widths[0] === 0 ? 1 : readBigEndian(decoded, position, widths[0]!); const field1 = readBigEndian(decoded, position + widths[0]!, widths[1]!); const field2 = readBigEndian(decoded, position + widths[0]! + widths[1]!, widths[2]!);
      if (type === null || field1 === null || field2 === null) return null; position += widths[0]! + widths[1]! + widths[2]!;
      const object = first + entry;
      if (type === 1 && !objects.has(idKey([object, field2]))) {
        const direct = parseIndirectObjectAt(data, field1); if (direct?.id[0] === object) objects.set(idKey(direct.id), direct);
      } else if (type === 2) {
        const streamKey = idKey([field1, 0]); let values = compressed.get(field1);
        if (!values) { const stream = objects.get(streamKey)?.value; values = stream?.kind === 'stream' ? objectStreamObjects(stream.value) ?? new Map() : new Map(); compressed.set(field1, values); }
        const value = values.get(field2); if (value !== undefined) objects.set(idKey([object, 0]), {id: [object, 0], value});
      }
    }
  }
  return dictionary;
}

function parseObjectBody(data: Uint8Array, start: number): [PdfObject | null, number] {
  const cursor = new Cursor(data, start); const value = parseObject(cursor);
  if (value?.kind === 'dictionary') { const stream = streamAfterDictionary(cursor, value.value); if (stream !== null) return [stream, cursor.position]; }
  return [value, cursor.position];
}

function parseTrailer(data: Uint8Array): PdfDictionary {
  const marker = bytes('trailer'); let index = -1; for (let cursor = 0; cursor <= data.length - marker.length; cursor++) { const found = indexOf(data, marker, cursor); if (found < 0) break; index = found; cursor = found + marker.length; }
  if (index < 0) return new Map(); const cursor = new Cursor(data, index + marker.length); const value = parseObject(cursor); return value?.kind === 'dictionary' ? value.value : new Map();
}

function parseObjects(data: Uint8Array): Map<string, {id: ObjectId; value: PdfObject}> {
  const objects = new Map<string, {id: ObjectId; value: PdfObject}>(); const text = latin(data);
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g; let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const object = Number(match[1]), generation = Number(match[2]); if (!Number.isSafeInteger(object) || !Number.isSafeInteger(generation)) continue;
    const [value] = parseObjectBody(data, match.index + match[0].length); if (value !== null) objects.set(idKey([object, generation]), {id: [object, generation], value});
  }
  return objects;
}

function objectBytes(value: PdfObject): Uint8Array {
  switch (value.kind) {
    case 'null': return bytes('null'); case 'boolean': return bytes(value.value ? 'true' : 'false'); case 'integer': return bytes(value.value.toString());
    case 'real': return bytes(String(value.value)); case 'name': return bytes('/' + latin(value.value).replace(/([\s()<>\[\]{}/%#])/gu, '#$1'.charCodeAt(0).toString(16).padStart(2, '0')));
    case 'string': { const text = latin(value.value).replace(/[\\()]/gu, '\\$&').replace(/\r/gu, '\\r').replace(/\n/gu, '\\n'); return bytes('(' + text + ')'); }
    case 'reference': return bytes(`${value.id[0]} ${value.id[1]} R`); case 'array': return bytes('[ ' + value.value.map(item => latin(objectBytes(item))).join(' ') + ' ]');
    case 'dictionary': return bytes('<< ' + [...value.value].map(([key, item]) => `/${key} ${latin(objectBytes(item))}`).join(' ') + ' >>');
    case 'stream': {
      const dictionary = new Map(value.value.dict); dictionary.set('Length', {kind: 'integer', value: BigInt(value.value.content.length)});
      const prefix = bytes(latin(objectBytes({kind: 'dictionary', value: dictionary})) + '\nstream\n'), suffix = bytes('\nendstream'), output = new Uint8Array(prefix.length + value.value.content.length + suffix.length);
      output.set(prefix); output.set(value.value.content, prefix.length); output.set(suffix, prefix.length + value.value.content.length); return output;
    }
  }
}

function inheritedDictionary(document: PdfDocument, id: ObjectId, key: string): PdfObject | null {
  let current: PdfObject | null = document.getObject(id), depth = 0;
  while (current !== null && depth++ < 64) {
    if (current.kind !== 'dictionary') return null;
    const value = current.value.get(key); if (value !== undefined) return value.kind === 'reference' ? document.getObject(value.id) : value;
    const parent = current.value.get('Parent'); current = parent?.kind === 'reference' ? document.getObject(parent.id) : null;
  }
  return null;
}

function pageIds(document: PdfDocument, id: ObjectId, output: Map<number, ObjectId>, next: {value: number}): void {
  const object = document.getObject(id); if (object?.kind !== 'dictionary') return;
  const type = object.value.get('Type'); const name = type?.kind === 'name' ? asName(type.value) : '';
  if (name === 'Page') { output.set(next.value++, id); return; }
  const kids = object.value.get('Kids'); const value = kids?.kind === 'reference' ? document.getObject(kids.id) : kids;
  if (value?.kind === 'array') for (const child of value.value) if (child.kind === 'reference') pageIds(document, child.id, output, next);
}

export class Document implements PdfDocument {
  readonly objects = new Map<string, {id: ObjectId; value: PdfObject}>();
  readonly trailer = new Map<string, PdfObject>();
  private nextId = 1;
  readonly version: string;
  private constructor(version: string) { this.version = version; }
  static withVersion(version: string): Document { return new Document(version); }
  static fromBytes(data: Uint8Array): Document { const document = new Document(latin(data.subarray(5, 8)) || '1.7'); for (const [key, value] of parseObjects(data)) document.objects.set(key, value); const streamTrailer = parseXrefStream(data, document.objects); const trailer = parseTrailer(data); for (const [key, value] of (trailer.size > 0 ? trailer : streamTrailer ?? new Map())) document.trailer.set(key, value); document.nextId = Math.max(1, ...[...document.objects.values()].map(item => item.id[0] + 1)); return document; }
  newObjectId(): ObjectId { return [this.nextId++, 0]; }
  addObject(value: PdfObject): ObjectId { const id = this.newObjectId(); this.objects.set(idKey(id), {id, value}); return id; }
  getObject(id: ObjectId): PdfObject | null { return this.objects.get(idKey(id))?.value ?? null; }
  getPages(): ReadonlyMap<number, ObjectId> { const pages = new Map<number, ObjectId>(), root = this.trailer.get('Root'); if (root?.kind === 'reference') { const catalog = this.getObject(root.id); const pagesObject = catalog?.kind === 'dictionary' ? catalog.value.get('Pages') : undefined; if (pagesObject?.kind === 'reference') pageIds(this, pagesObject.id, pages, {value: 1}); } return pages; }
  getPageContent(id: ObjectId): Uint8Array { const page = this.getObject(id); if (page?.kind !== 'dictionary') return new Uint8Array(); const value = page.value.get('Contents'); const contents = value?.kind === 'reference' ? this.getObject(value.id) : value; const streams = contents?.kind === 'array' ? contents.value : contents ? [contents] : []; const parts = streams.flatMap(item => { const stream = item.kind === 'reference' ? this.getObject(item.id) : item; return stream?.kind === 'stream' ? [this.decompressStream(stream.value) ?? new Uint8Array()] : []; }); const size = parts.reduce((total, part) => total + part.length, 0); const result = new Uint8Array(size); let offset = 0; for (const part of parts) { result.set(part, offset); offset += part.length; } return result; }
  getPageResources(id: ObjectId): readonly [PdfDictionary | null, ObjectId[]] { const page = this.getObject(id); if (page?.kind !== 'dictionary') return [null, []]; const direct = page.value.get('Resources'); if (direct?.kind === 'dictionary') return [direct.value, []]; const ids: ObjectId[] = []; let current: PdfObject | null = page; let depth = 0; while (current?.kind === 'dictionary' && depth++ < 64) { const value = current.value.get('Resources'); if (value?.kind === 'reference') ids.push(value.id); else if (value?.kind === 'dictionary') return [value.value, ids]; const parent = current.value.get('Parent'); current = parent?.kind === 'reference' ? this.getObject(parent.id) : null; } return [null, ids]; }
  decodeContent(data: Uint8Array): Content | null { try { const cursor = new Cursor(data), operations: Operation[] = [], operands: PdfObject[] = []; while (true) { cursor.skip(); if (cursor.position >= data.length) break; const start = cursor.position; const item = parseObject(cursor); if (item !== null) { operands.push(item); continue; } cursor.position = start; const operator = cursor.word(); if (!operator) break; operations.push({operator, operands: operands.splice(0)}); } return {operations}; } catch { return null; } }
  decompressStream(stream: PdfStream): Uint8Array | null { return decodeFilters(stream.dict, stream.content); }
  isEncrypted(): boolean { return this.trailer.has('Encrypt'); }
  saveTo(output: number[]): void { const head = bytes(`%PDF-${this.version}\n%\xFF\xFF\xFF\xFF\n`), offsets = new Map<string, number>(); output.push(...head); for (const {id, value} of [...this.objects.values()].sort((a, b) => a.id[0] - b.id[0])) { offsets.set(idKey(id), output.length); output.push(...bytes(`${id[0]} ${id[1]} obj\n`), ...objectBytes(value), ...bytes('\nendobj\n')); } const xref = output.length; const max = Math.max(0, ...[...this.objects.values()].map(item => item.id[0])); output.push(...bytes(`xref\n0 ${max + 1}\n0000000000 65535 f \n`)); for (let id = 1; id <= max; id++) { const offset = offsets.get(idKey([id, 0])) ?? 0; output.push(...bytes(`${String(offset).padStart(10, '0')} 00000 n \n`)); } const trailer = new Map(this.trailer); trailer.set('Size', {kind: 'integer', value: BigInt(max + 1)}); output.push(...bytes(`trailer\n${latin(objectBytes({kind: 'dictionary', value: trailer}))}\nstartxref\n${xref}\n%%EOF\n`)); }
}

function asciiHex(data: Uint8Array): Uint8Array { const text = latin(data).replace(/>.*$/su, '').replace(/\s/gu, ''), out: number[] = []; for (let i = 0; i < text.length; i += 2) out.push(Number.parseInt(text.slice(i, i + 2).padEnd(2, '0'), 16)); return Uint8Array.from(out); }
function ascii85(data: Uint8Array): Uint8Array { const text = latin(data).replace(/~>.*$/su, '').replace(/\s/gu, ''), out: number[] = []; let group: number[] = []; const flush = (): void => { let value = 0; for (const digit of group) value = value * 85 + digit; for (let i = group.length; i < 5; i++) value = value * 85 + 84; const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]; out.push(...bytes.slice(0, Math.max(0, group.length - 1))); group = []; }; for (const char of text) { if (char === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; } const code = char.charCodeAt(0); if (code >= 33 && code <= 117) { group.push(code - 33); if (group.length === 5) flush(); } } if (group.length > 0) flush(); return Uint8Array.from(out); }
function runLength(data: Uint8Array): Uint8Array { const out: number[] = []; for (let i = 0; i < data.length;) { const length = data[i++]!; if (length === 128) break; if (length <= 127) { out.push(...data.subarray(i, i + length + 1)); i += length + 1; } else { const value = data[i++] ?? 0; for (let count = 0; count < 257 - length; count++) out.push(value); } } return Uint8Array.from(out); }

export async function loadPdfDocument(data: Uint8Array, options: {password: string | null} = {password: null}): Promise<Document> {
  if (data.length < 5 || latin(data.subarray(0, 5)) !== '%PDF-') throw new Error('PDF header missing');
  const document = Document.fromBytes(data); if (document.isEncrypted() && options.password === null) throw new Error('encrypted PDF requires a password'); if (document.isEncrypted()) throw new Error('encrypted PDF is not supported by the TypeScript object owner');
  return document;
}
