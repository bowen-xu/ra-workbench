// Physical SQLite value boundary; domain callers retain their own error classification.
import {toI64, toU64} from '@research-assistant/workbench-backend-sdk/integers';

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('Invalid SQLite column type: expected TEXT');
  return value;
}

export type SqlStorageType = 'Null' | 'Integer' | 'Real' | 'Text' | 'Blob';

/** Original typed row error. No column payload is retained in diagnostics. */
export class InvalidColumnType extends TypeError {
  readonly kind = 'InvalidColumnType';
  constructor(readonly column: number, readonly columnName: string, readonly sqlType: SqlStorageType) {
    super(`Invalid column type ${sqlType} at index: ${column}, name: ${columnName}`); this.name = 'InvalidColumnType';
  }
}

/** Original JSON/domain conversion failure; the originating cause stays local. */
export class FromSqlConversionFailure extends Error {
  readonly kind = 'FromSqlConversionFailure';
  constructor(readonly column: number, readonly sqlType: SqlStorageType, cause: unknown) {
    super(`Conversion error from type ${sqlType} at index: ${column}`, {cause}); this.name = 'FromSqlConversionFailure';
  }
}

/** Read typeof(column) in the same SQL row: mixed Node numbers cannot distinguish
 * INTEGER 1 from REAL 1.0. Domain callers keep the original column-read order. */
export function columnText(value: unknown, column: number, name: string, storage: unknown): string {
  let sqlType: SqlStorageType;
  switch (storage) {
    case 'null': sqlType = 'Null'; break;
    case 'integer': sqlType = 'Integer'; break;
    case 'real': sqlType = 'Real'; break;
    case 'text': sqlType = 'Text'; break;
    case 'blob': sqlType = 'Blob'; break;
    default: throw new TypeError('Invalid SQLite storage class observation');
  }
  if (typeof value !== 'string') throw new InvalidColumnType(column, name, sqlType);
  return value;
}

export function optionalText(value: unknown): string | null {return value === null ? null : text(value);}

export function integer(value: unknown): bigint {
  if (typeof value !== 'number' && typeof value !== 'bigint') throw new TypeError('Invalid SQLite column type: expected INTEGER');
  return toI64(value);
}

export function optionalInteger(value: unknown): bigint | null {return value === null ? null : integer(value);}

export function unsignedInteger(value: unknown): bigint {return toU64(integer(value));}
