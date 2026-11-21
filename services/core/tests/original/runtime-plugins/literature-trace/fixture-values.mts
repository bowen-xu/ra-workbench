import {PaperTemplateSnapshotSerde, type PaperTemplateSnapshot} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {sqlInteger} from '../../sqlite-values.mts';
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

/** Original serde_json::to_value for the owned public template snapshot. */
export function templateSnapshotValue(value: PaperTemplateSnapshot | null): JsonValue {
  return value === null ? null : decodeJsonValue(PaperTemplateSnapshotSerde.encode(value));
}
/** Original small fixture counts remain numbers after exact SQL integer validation. */
export function sqlCount(value: unknown): number {
  const count = sqlInteger(value);
  assert.ok(count >= 0n && count <= BigInt(Number.MAX_SAFE_INTEGER));
  return Number(count);
}
