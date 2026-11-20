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

export const fixedUuid = (n: bigint): string => '00000000-0000-0000-0000-' + n.toString(16).padStart(12, '0');
