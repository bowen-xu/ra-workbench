import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import assert from 'node:assert/strict';
import {encodeJsonValue, isJsonObject, type JsonEncodeValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** Rust serde_json::from_value through the DTO's actual public decoder.
 * Keep custom constructors, closed fields, defaults and exact integer checks.
 */
export function fromJson<T>(serde: Serde<T>, value: JsonEncodeValue): T {
  return serde.decode(encodeJsonValue(value));
}

/** Original queue/status fixture object check, shared by its pure wire cases. */
export function object(value: JsonValue | undefined): Record<string, JsonValue> {
  assert.ok(isJsonObject(value));
  return value;
}

export function string(value: JsonValue | undefined): string {
  assert.ok(typeof value === 'string', 'original JSON string required');
  return value;
}

/** Catch/SQL observations retain unknown fields until each field is checked. */
export function record(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'original fixture record required');
  return value as Record<string, unknown>;
}

export function array(value: JsonValue | undefined): JsonValue[] {
  assert.ok(Array.isArray(value), 'original JSON array required');
  return value;
}

/** Original test unwrap/expect: retain the same present value and reject absence. */
export function requiredValue<T>(value: T): NonNullable<T> {
  assert.ok(value !== null && value !== undefined, 'original fixture value required');
  return value;
}

/** A freshly owned test DTO may be edited without making the public SDK mutable.
 * Homomorphic mapping preserves tuple positions as well as ordinary arrays.
 */
// Keep recursive opaque JSON payloads at their public boundary; original object/array
// helpers narrow those values before editing. This also avoids unbounded expansion.
type MethodKeys<T> = {[K in keyof T]-?: Extract<T[K], (...arguments_: never[]) => unknown> extends never ? never : K}[keyof T];
export type MutableDto<T> = [JsonValue] extends [T] ? T
  : T extends Uint8Array ? T
  : T extends (...arguments_: never[]) => unknown ? T
  : T extends readonly unknown[] ? {-readonly [K in keyof T]: MutableDto<T[K]>}
  : T extends object ? [MethodKeys<T>] extends [never] ? {-readonly [K in keyof T]: MutableDto<T[K]>} : T : T;
/** Use the real codec for DTOs containing opaque SDK value objects. Their
 * constructors and private invariants must survive the owned test copy. */
export function copyDto<T>(value: T, serde?: Serde<T>): MutableDto<T> {
  return (serde === undefined ? structuredClone(value) : serde.decode(serde.encode(value))) as MutableDto<T>;
}

export const fixedUuid = (n: bigint): string => '00000000-0000-0000-0000-' + n.toString(16).padStart(12, '0');
