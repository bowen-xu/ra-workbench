import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Finite serde_json::Value access ports; the shared SDK JSON codec remains the sole parser/encoder.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export function object(value: JsonValue | undefined): Record<string, JsonValue> | null {return isJsonObject(value) ? value : null;}
export function get(value: JsonValue | undefined, key: string): JsonValue | undefined {return object(value)?.[key];}
export function field(value: JsonValue | undefined, key: string): JsonValue {return get(value, key) ?? null;}
export function array(value: JsonValue | undefined): JsonValue[] | null {return Array.isArray(value) ? value : null;}
export function string(value: JsonValue | undefined): string | null {return typeof value === 'string' ? value : null;}
export function int64(value: JsonValue | undefined): bigint | null {return typeof value === 'bigint' && value >= -9223372036854775808n && value <= 9223372036854775807n ? value : null;}
export function sorted(values: Iterable<string>): string[] {return [...values].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));}
