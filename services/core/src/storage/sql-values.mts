// Physical SQLite value boundary; domain callers retain their own error classification.
import {toI64, toU64} from '@research-assistant/workbench-backend-sdk/integers';

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('Invalid SQLite column type: expected TEXT');
  return value;
}

export function optionalText(value: unknown): string | null {return value === null ? null : text(value);}

export function integer(value: unknown): bigint {
  if (typeof value !== 'number' && typeof value !== 'bigint') throw new TypeError('Invalid SQLite column type: expected INTEGER');
  return toI64(value);
}

export function optionalInteger(value: unknown): bigint | null {return value === null ? null : integer(value);}

export function unsignedInteger(value: unknown): bigint {return toU64(integer(value));}
