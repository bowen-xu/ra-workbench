import assert from 'node:assert/strict';
// Original responses_native.rs cfg(test) NativeScope::fixture; test-only mutable borrows.
import type {NativeScope} from '../../../../src/agent/model/responses-native.mts';
import {isJsonObject,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export type Mutable<T> = T extends Uint8Array ? T
  : T extends (...arguments_: never[]) => unknown ? T
  : T extends readonly (infer Item)[] ? Mutable<Item>[]
  : T extends object ? {-readonly [K in keyof T]: Mutable<T[K]>} : T;
export const mutable = <T,>(value:T):Mutable<T> => structuredClone(value) as Mutable<T>;
export function borrowMutable<T extends object>(value:T):{-readonly [Key in keyof T]:T[Key]} {return value;}
export {sqlInteger,sqlText,sqlValues} from '../../sqlite-values.mts';
export function defined<T>(value:T|undefined):T {
  if(value===undefined)throw new Error('original fixture expected a defined value');
  return value;
}
export function text(value:JsonValue|undefined):string {assert.ok(typeof value==='string');return value;}
export function must<T>(value:T|null|undefined):NonNullable<T> {
  if(value===null||value===undefined)throw new Error('original fixture expected a value');
  return value;
}
export const record = (value:JsonValue|undefined):Record<string,JsonValue> => {
  if (!isJsonObject(value)) throw new Error('fixture object');
  return value;
};
export const array = (value:JsonValue|undefined):JsonValue[] => {
  if (!Array.isArray(value)) throw new Error('fixture array');
  return value;
};
export function nativeScope():NativeScope {
  return {model:{providerId:'fixture',modelId:'fixture',revision:null},
    account_scope:'00000000-0000-0000-0000-000000000001'};
}

export function jsonInteger(value:JsonValue|undefined):bigint{assert.ok(typeof value==='bigint');return value;}
