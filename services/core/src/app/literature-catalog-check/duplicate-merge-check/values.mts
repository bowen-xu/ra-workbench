// Shared original synthetic-harness value operations. The SDK remains the sole JSON/DTO codec.
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {NativeHostError} from '../../../runtime-plugins/native/diagnostics.mts';
export {rustEqual as equal};
export function field(value: JsonValue | undefined, ...keys: readonly (string | number)[]): JsonValue {
  let current: JsonValue = value ?? null;
  for (const key of keys) current = typeof key === 'number' && Array.isArray(current) ? current[key] ?? null : typeof key === 'string' && isJsonObject(current) ? current[key] ?? null : null;
  return current;
}
export function object(value: JsonValue | undefined): Record<string, JsonValue> {if (!isJsonObject(value)) throw new Error('original object missing'); return Object.fromEntries(Object.entries(value));}
export function array(value: JsonValue | undefined): readonly JsonValue[] {if (!Array.isArray(value)) throw new Error('original array missing'); return value;}
export function text(value: JsonValue | undefined): string {if (typeof value !== 'string') throw new Error('original text missing'); return value;}
export function integer(value: JsonValue | undefined): bigint {if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw new Error('original integer missing');}
export function has(value: JsonValue | undefined, key: string): boolean {return isJsonObject(value) && Object.hasOwn(value, key);}
export function jsonText(value: JsonValue): string {return Buffer.from(encodeCanonicalJsonValue(value)).toString('utf8');}
export function wire<T>(serde: Serde<T>, value: T): JsonValue {return decodeJsonValue(serde.encode(value));}
export function arrayWire<T>(serde: Serde<T>, value: readonly T[]): JsonValue {return wire(defineSerde<readonly T[]>({kind: 'array', item: serde.shape}), value);}
export function arrayText<T>(serde: Serde<T>, value: readonly T[]): string {return Buffer.from(defineSerde<readonly T[]>({kind: 'array', item: serde.shape}).encode(value)).toString('utf8');}
export async function nativeFailure(operation: Promise<unknown>, message: string): Promise<NativeHostError> {try {await operation;} catch (cause) {if (cause instanceof NativeHostError) return cause; throw cause;} throw new Error(message);}

function isJsonObject(value:JsonValue|undefined):value is {readonly [key:string]:JsonValue}{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
