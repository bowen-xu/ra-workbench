/** Physical SQLite values. Domain decoding remains with the original SQL caller. */
import type {SqlInputDiagnostic} from '../sql-input-error.mts';
export type SqlValue = string | number | bigint | Uint8Array | null;
export type IntegerMode = 'number' | 'bigint' | 'mixed';
export type {SqlFunctionOptions as FunctionOptions} from '../sql-functions.mts';
export interface AuthorizerContext {readonly code: number; readonly argument1: string | null; readonly argument2: string | null; readonly database: string | null; readonly accessor: string | null}
export type Authorization = 'allow' | 'deny' | 'ignore';
export type HookKind = 'commit' | 'rollback' | 'update';
export type UpdateAction = 'insert' | 'update' | 'delete';
const errors = ['SQLITE_OK','SQLITE_ERROR','SQLITE_INTERNAL','SQLITE_PERM','SQLITE_ABORT','SQLITE_BUSY','SQLITE_LOCKED','SQLITE_NOMEM','SQLITE_READONLY','SQLITE_INTERRUPT','SQLITE_IOERR','SQLITE_CORRUPT','SQLITE_NOTFOUND','SQLITE_FULL','SQLITE_CANTOPEN','SQLITE_PROTOCOL','SQLITE_EMPTY','SQLITE_SCHEMA','SQLITE_TOOBIG','SQLITE_CONSTRAINT','SQLITE_MISMATCH','SQLITE_MISUSE','SQLITE_NOLFS','SQLITE_AUTH','SQLITE_FORMAT','SQLITE_RANGE','SQLITE_NOTADB','SQLITE_NOTICE','SQLITE_WARNING'] as const;
export class NativeSqliteError extends Error {
  readonly code: string;
  readonly input: SqlInputDiagnostic | undefined;
  readonly triggerMessage: string | undefined;
  constructor(readonly errno: number, readonly operation: string, options?: ErrorOptions & {readonly input?: SqlInputDiagnostic; readonly triggerMessage?: string}) {
    const code = errors[errno & 255] ?? 'SQLITE_ERROR';
    super(`${code}: ${operation} (sqliteExtendedCode=${errno})${options?.triggerMessage === undefined ? '' : ': ' + options.triggerMessage}`, options); this.code = code; this.name = 'NativeSqliteError'; this.input = options?.input; this.triggerMessage = options?.triggerMessage;
  }
}
