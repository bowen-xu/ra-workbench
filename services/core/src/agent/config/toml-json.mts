// Original config.rs TOML-to-Serde boundary, shared by the existing Node configuration readers.
import type {JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export function tomlJsonValue(value: unknown): JsonEncodeValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint' || typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map(tomlJsonValue);
  if (typeof value !== 'object' || (Object.getPrototypeOf(value) !== null && Object.getPrototypeOf(value) !== Object.prototype)) throw new TypeError('TOML value cannot be represented as JSON');
  return new Map(Object.entries(value).map(([key, child]) => [key, tomlJsonValue(child)]));
}
