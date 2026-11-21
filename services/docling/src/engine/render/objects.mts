/** Original render/objects.rs helpers over the sole decoded PDF object owner. */
import type {PdfDictionary, PdfDocument, PdfObject, PdfStream} from '../pdf/object-model.mts';
export type {PdfDictionary, PdfDocument, PdfObject, PdfStream};
export type Key = string | Uint8Array;
const text = (key: Key): string => typeof key === 'string' ? key : Buffer.from(key).toString('latin1');
export function deref(document: PdfDocument, object: PdfObject): PdfObject {return object.kind === 'reference' ? document.getObject(object.id) ?? object : object;}
export function asDict(document: PdfDocument, object: PdfObject): PdfDictionary | null {const value = deref(document, object); return value.kind === 'dictionary' ? value.value : value.kind === 'stream' ? value.value.dict : null;}
export function asStream(document: PdfDocument, object: PdfObject): PdfStream | null {const value = deref(document, object); return value.kind === 'stream' ? value.value : null;}
export function num(object: PdfObject): number | null {return object.kind === 'integer' ? Number(object.value) : object.kind === 'real' ? Math.fround(object.value) : null;}
export function nums(document: PdfDocument, object: PdfObject): number[] | null {
  const value = deref(document, object); if (value.kind !== 'array') return null;
  return value.value.flatMap(entry => {const value = num(deref(document, entry)); return value === null ? [] : [value];});
}
export function name(object: PdfObject): Uint8Array | null {return object.kind === 'name' ? object.value : null;}
export function get(document: PdfDocument, dictionary: PdfDictionary, key: Key): PdfObject | null {const value = dictionary.get(text(key)); return value === undefined ? null : deref(document, value);}
export function get2(document: PdfDocument, dictionary: PdfDictionary, key: Key, alternate: Key): PdfObject | null {return get(document, dictionary, key) ?? get(document, dictionary, alternate);}
export function getNum(document: PdfDocument, dictionary: PdfDictionary, key: Key): number | null {const value = get(document, dictionary, key); return value === null ? null : num(value);}
const castI64 = (value: number): bigint => Number.isNaN(value) ? 0n : value <= -9223372036854775808 ? -0x8000_0000_0000_0000n : value >= 9223372036854775807 ? 0x7fff_ffff_ffff_ffffn : BigInt(Math.trunc(value));
export function getInt(document: PdfDocument, dictionary: PdfDictionary, key: Key): bigint | null {const value = get(document, dictionary, key); return value?.kind === 'integer' ? value.value : value?.kind === 'real' ? castI64(Math.fround(value.value)) : null;}
export function getInt2(document: PdfDocument, dictionary: PdfDictionary, key: Key, alternate: Key): bigint | null {return getInt(document, dictionary, key) ?? getInt(document, dictionary, alternate);}
export function getBool(document: PdfDocument, dictionary: PdfDictionary, key: Key): boolean | null {const value = get(document, dictionary, key); return value?.kind === 'boolean' ? value.value : value?.kind === 'integer' ? value.value !== 0n : null;}
export function getBool2(document: PdfDocument, dictionary: PdfDictionary, key: Key, alternate: Key): boolean | null {return getBool(document, dictionary, key) ?? getBool(document, dictionary, alternate);}
export function getName(document: PdfDocument, dictionary: PdfDictionary, key: Key): Uint8Array | null {const value = get(document, dictionary, key); return value === null ? null : name(value);}
export function getDict(document: PdfDocument, dictionary: PdfDictionary, key: Key): PdfDictionary | null {const value = dictionary.get(text(key)); return value === undefined ? null : asDict(document, value);}
export function resource(document: PdfDocument, resources: PdfDictionary | null, kind: Key, resourceName: Key): PdfObject | null {
  const owner = resources?.get(text(kind)); if (owner === undefined) return null;
  return asDict(document, owner)?.get(text(resourceName)) ?? null;
}
export function streamData(document: PdfDocument, stream: PdfStream): Uint8Array | null {return document.decompressStream(stream);}

/** Stable cache/debug representation matching the original Map traversal. */
export function formatDictionaryDebug(dictionary: PdfDictionary): string {
  const format = (object: PdfObject, depth: number): string => {
    if (depth > 32) return '<depth>';
    switch (object.kind) {
      case 'null': return 'null';
      case 'boolean': return object.value ? 'true' : 'false';
      case 'integer': return object.value.toString();
      case 'real': return String(object.value);
      case 'name': return `/${Buffer.from(object.value).toString('latin1')}`;
      case 'string': return `<${Buffer.from(object.value).toString('hex')}>`;
      case 'reference': return `${object.id[0]} ${object.id[1]} R`;
      case 'array': return `[${object.value.map(item => format(item, depth + 1)).join(',')}]`;
      case 'dictionary': return `<<${[...object.value].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}:${format(value, depth + 1)}`).join(',')}>>`;
      case 'stream': return `stream:${format({kind: 'dictionary', value: object.value.dict}, depth + 1)}`;
    }
  };
  return format({kind: 'dictionary', value: dictionary}, 0);
}
