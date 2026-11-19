// Test-only owned buffers for the original Rust &mut fixtures. No runtime owner.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '../../src/primitives.mts';
export type Owned<T> = T extends readonly (infer U)[] ? Owned<U>[] : T extends object ? {-readonly [Key in keyof T]: Owned<T[Key]>} : T;
export function object(value: JsonValue): Readonly<Record<string, JsonValue>> {
  if (!isJsonObject(value)) throw new Error('original JSON object fixture');
  return value;
}
export function array(value: JsonValue): readonly JsonValue[] {
  if (!Array.isArray(value)) throw new Error('original JSON array fixture');
  return value;
}
