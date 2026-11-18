/** Rust str/char primitives shared by the original Agent modules. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
/** Narrow an already decoded JsonValue; this does not parse or validate a second wire format. */
export function isJsonObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function utf8Length(value: string): bigint {
  let bytes = 0n;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    if (point >= 0xd800 && point <= 0xdfff) throw new TypeError('invalid Unicode scalar string');
    bytes += point <= 0x7f ? 1n : point <= 0x7ff ? 2n : point <= 0xffff ? 3n : 4n;
  }
  return bytes;
}

export function rustTrim(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

export function hasControl(value: string): boolean {return /\p{Cc}/u.test(value);}

export function compareRustStrings(left: string, right: string): number {
  const a = [...left];
  const b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = (a[index]?.codePointAt(0) ?? 0) - (b[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

export function validIdentity(value: string, maxBytes: bigint = 1024n): boolean {
  return rustTrim(value) !== '' && utf8Length(value) <= maxBytes && !hasControl(value);
}

export function utf8Prefix(value: string, maxBytes: bigint): string {
  let bytes = 0n;
  let end = 0;
  for (const character of value) {
    const next = utf8Length(character);
    if (bytes + next > maxBytes) break;
    bytes += next;
    end += character.length;
  }
  return value.slice(0, end);
}

/** Rust str::get byte-range semantics, including UTF-8 boundary rejection. */
export function utf8Slice(value: string, start: bigint, end: bigint): string | undefined {
  if (start < 0n || end < start) return undefined;
  let bytes = 0n;
  let offset = 0;
  let first: number | undefined = start === 0n ? 0 : undefined;
  let last: number | undefined = end === 0n ? 0 : undefined;
  for (const character of value) {
    if (first !== undefined && last !== undefined) break;
    bytes += utf8Length(character);
    offset += character.length;
    if (bytes === start) first = offset;
    if (bytes === end) last = offset;
    if (bytes > end) break;
  }
  return first === undefined || last === undefined ? undefined : value.slice(first, last);
}

export function saturatingUsizeAdd(left: bigint, right: bigint): bigint {
  const result = left + right;
  return result > (1n << 64n) - 1n ? (1n << 64n) - 1n : result;
}

/** UUID fields are already decoded by the receiving original DTO adapter. */
export function isNilUuid(value: string): boolean {
  return value.replaceAll('-', '').replace(/^urn:uuid:/u, '').replace(/[{}]/gu, '')
    === '00000000000000000000000000000000';
}

/** Derived Rust PartialEq for owned DTOs/byte slices; no getters, handles or platform objects. */
export function ownedValueEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (left instanceof Uint8Array || right instanceof Uint8Array) return left instanceof Uint8Array && right instanceof Uint8Array
    && left.length === right.length && left.every((byte, index) => byte === right[index]);
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every((value, index) => ownedValueEqual(value, right[index]));
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && ownedValueEqual(a[key], b[key]));
}
