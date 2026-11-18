// Decoded-object boundary used by the original lopdf-based PDF readers.
// Byte parsing, stream filters and content tokenization belong to the mature
// platform parser adapter, not to a second application PDF parser.
export type ObjectId = readonly [number, number];
export type PdfDictionary = ReadonlyMap<string, PdfObject>;
export interface PdfStream {dict: PdfDictionary; content: Uint8Array;}
export type PdfObject = {kind: 'null'} | {kind: 'boolean'; value: boolean}
  | {kind: 'integer'; value: bigint} | {kind: 'real'; value: number}
  | {kind: 'name'; value: Uint8Array} | {kind: 'string'; value: Uint8Array; format: 'literal' | 'hexadecimal'}
  | {kind: 'array'; value: PdfObject[]} | {kind: 'dictionary'; value: PdfDictionary}
  | {kind: 'stream'; value: PdfStream} | {kind: 'reference'; id: ObjectId};
export interface Operation {operator: string; operands: PdfObject[];}
export interface Content {operations: Operation[];}
export interface PdfDocument {
  readonly objects: ReadonlyMap<string, {id: ObjectId; value: PdfObject}>;
  readonly trailer: PdfDictionary;
  getObject(id: ObjectId): PdfObject | null;
  getPages(): ReadonlyMap<number, ObjectId>;
  getPageContent(id: ObjectId): Uint8Array;
  getPageResources(id: ObjectId): readonly [PdfDictionary | null, ObjectId[]];
  decodeContent(bytes: Uint8Array): Content | null;
  decompressStream(stream: PdfStream): Uint8Array | null;
  isEncrypted(): boolean;
}
export function deref(document: PdfDocument, object: PdfObject | null | undefined): PdfObject | null {
  return object == null ? null : object.kind === 'reference' ? document.getObject(object.id) : object;
}
export function dictionary(object: PdfObject | null | undefined): PdfDictionary | null;
export function dictionary(document: PdfDocument, object: PdfObject | null | undefined): PdfDictionary | null;
export function dictionary(first: PdfDocument | PdfObject | null | undefined, second?: PdfObject | null): PdfDictionary | null {const object=first&&'getObject' in first?deref(first,second):first;return object?.kind==='dictionary'?object.value:null;}
export function array(object: PdfObject | null | undefined): PdfObject[] | null;
export function array(document: PdfDocument, object: PdfObject | null | undefined): PdfObject[] | null;
export function array(first: PdfDocument | PdfObject | null | undefined, second?: PdfObject | null): PdfObject[] | null {const object=first&&'getObject' in first?deref(first,second):first;return object?.kind==='array'?object.value:null;}
export function name(object: PdfObject | null | undefined): Uint8Array | null {return object?.kind === 'name' ? object.value : null;}
export function stringBytes(object: PdfObject | null | undefined): Uint8Array | null {return object?.kind === 'string' ? object.value : null;}
export function reference(object: PdfObject | null | undefined): ObjectId | null {return object?.kind === 'reference' ? object.id : null;}
export function stream(object: PdfObject | null | undefined): PdfStream | null {return object?.kind === 'stream' ? object.value : null;}
export function number(object: PdfObject | null | undefined): number | null {return object?.kind === 'integer' ? Number(object.value) : object?.kind === 'real' ? Math.fround(object.value) : null;}
/** PDF name/dictionary keys are bytes, encoded one-to-one with Latin-1 here. */
export function nameText(value: Uint8Array | PdfObject | null | undefined): string {const bytes=value instanceof Uint8Array?value:value?.kind==='name'?value.value:null;return bytes?Buffer.from(bytes).toString('latin1'):'';}
export function keyBytes(key: string): Uint8Array {return Buffer.from(key, 'latin1');}
export function nameIs(object: PdfObject | null | undefined, expected: string): boolean {const bytes = name(object); return bytes !== null && nameText(bytes) === expected;}
export function idKey([object, generation]: ObjectId): string {return `${object}:${generation}`;}
