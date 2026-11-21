import assert from 'node:assert/strict';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** Narrow observed fixture JSON without cloning the object edited by the case. */
export function isFixtureJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isFixtureJson);
  return typeof value === 'object' && Object.values(value).every(isFixtureJson);
}
export function errorWire(error: unknown): Record<string, JsonValue> {
  assert.ok(typeof error === 'object' && error !== null && 'toJSON' in error && typeof error.toJSON === 'function');
  const value: unknown = error.toJSON();
  assert.ok(isFixtureJson(value));
  assert.ok(isJsonObject(value));
  return value;
}
