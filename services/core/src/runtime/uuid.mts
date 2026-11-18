/** Original uuid::Uuid text/byte semantics, with generation supplied by uuidjs. */
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {v5 as generateV5} from 'uuid';

export {v4, v7} from 'uuid';

/** Historical IDs use the shared Rust-compatible parser, including non-RFC bits. */
export function parse(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(normalizeUuid(value).replaceAll('-', ''), 'hex'));
}

/** Rust from_slice requires exactly sixteen bytes and formats every bit pattern. */
export function stringify(value: Uint8Array | readonly number[]): string {
  if (value.length !== 16 || [...value].some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new TypeError('UUID requires sixteen bytes');
  }
  return normalizeUuid(Buffer.from(value).toString('hex'));
}

/** Original get_version_num inspects the nibble without imposing RFC variant bits. */
export function version(value: string): number {
  return parse(value)[6]! >>> 4;
}

/** v5 consumes the same namespace bytes as the original Uuid::new_v5 owner. */
export function v5(name: string | Uint8Array, namespace: string | Uint8Array): string {
  return generateV5(name, typeof namespace === 'string' ? parse(namespace) : namespace);
}
