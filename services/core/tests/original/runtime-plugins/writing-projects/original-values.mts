/** Test-owned values: preserve the original text/Serde boundary without weakening public DTOs. */
import {decodeJsonValue as decodeBytes, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import assert from 'node:assert/strict';
import {object, array} from '../../hbs-storage/fixture.mts';
export {object, array, at} from '../../hbs-storage/fixture.mts';
export type Mutable<T> = {-readonly [K in keyof T]: T[K]};
export type JsonObject = {[key: string]: JsonValue};
export function decodeJsonValue(value: string | Uint8Array): JsonValue {
  return decodeBytes(typeof value === 'string' ? Buffer.from(value, 'utf8') : value);
}
/** Flow catch boundaries erase generics. Revalidate through the same public producer. */
export function checked<T>(serde: Serde<T>, value: unknown): T {
  return serde.decode(encodeJsonValue(writeShape(serde.shape, value)));
}
export function must<T>(value: T | null | undefined): T {
  assert.ok(value !== undefined && value !== null, 'original fixture value required'); return value;
}
export function integer(value: unknown): bigint {
  assert.ok(typeof value === 'bigint' || typeof value === 'number' && Number.isSafeInteger(value)); return BigInt(value);
}
export function objects(value: JsonValue | undefined): JsonObject[] {return array(value).map(object);}
