import type {SqlStorageType} from './sql-values.mts';
import type {SqlFunctions} from './sql-functions.mts';
import type {SqlObservation} from './sql-authorizer.mts';
import type {PluginDataPolicy} from './plugin-data-policy.mts';
import type {Account} from '@research-assistant/data-runtime';

export type IntegerMode = 'number' | 'bigint' | 'mixed';
export type SqlRow = Record<string, unknown>;
export type SqlBindValue = string | number | bigint | boolean | null | undefined | Uint8Array | ArrayBuffer | DataView | Date | RegExp;
export interface MutationResult {
  readonly lastID: number | bigint;
  readonly changes: number;
}
/** Typed reads retain INTEGER as bigint and TEXT as owned UTF-8 bytes.
 * Column consumers decode text in the original read order. */
export interface TypedSqlRow {
  /** INTEGER stays bigint; TEXT stays raw UTF-8 until the consumer reads it. */
  readonly values: readonly unknown[];
  readonly columns: readonly {readonly name: string; readonly type: SqlStorageType}[];
}
/** Private physical spool: each row is SQLite type (one byte), UTF-8 length
 * (eight-byte unsigned big endian), then TEXT bytes. Non-TEXT keeps its type
 * with length zero; its value is deliberately not projected as TEXT.
 * Only a complete successful result may be published. Caller owns/syncs the
 * empty regular-file descriptor and retains it until the operation settles. */
export interface TextColumnStreamResult {
  readonly rows: number;
  readonly byteSize: number;
  readonly sha256: string;
}
export interface Statement {
  readonly columns: readonly {readonly name: string}[] | undefined;
  readonly readonly: boolean | undefined;
  readonly parameterCount: number | undefined;
  bind(...values: unknown[]): Promise<unknown>;
  /** Actual runtime column types, captured by the physical owner with the row. */
  getTyped?(): Promise<TypedSqlRow | undefined>;
  /** An already-bound, unstepped readonly statement with exactly one column.
   * Cancellation waits for the actual worker operation to settle. A worker
   * fault without confirmed exit retains this operation and fd ownership;
   * even a rejected connection close does not establish release. */
  streamTextColumn?(descriptor: number, signal?: AbortSignal, maxBytes?: number): Promise<TextColumnStreamResult>;
  /** Original physical statement counters; reset returns the pre-reset value. */
  status?(counter: number, reset?: boolean): number | Promise<number>;
  get(): Promise<SqlRow | undefined>;
  get(options: {rowMode: 'array'}): Promise<SqlRow | unknown[] | undefined>;
  all(): Promise<SqlRow[]>;
  /** Batched positional row read in a single worker round-trip when supported. */
  allArrays?(values?: readonly unknown[]): Promise<unknown[][]>;
  /** Existing driver's positional reads; absent on a worker-owned connection. */
  allSync?(values: SqlBindValue[], options: {rowMode: 'array'}): unknown[][];
  getSync?(values: SqlBindValue[], options: {rowMode: 'array'}): unknown[] | undefined;
  run(...values: unknown[]): Promise<MutationResult>;
  iterate(...values: unknown[]): AsyncIterableIterator<SqlRow>;
  reset(): Promise<unknown>;
  finalize(): Promise<void>;
}
export interface Backup {
  step(pages: number): Promise<boolean>;
  finish(): Promise<unknown>;
}
/** The physical SQL port owned by Database. Its mutex remains Core admission. */
export interface Connection extends SqlFunctions {
  readonly open: boolean;
  readonly inTransaction: boolean;
  readonly integerMode: IntegerMode;
  readonly totalChanges: number | bigint;
  configure(option: 'integerMode', value: IntegerMode): unknown;
  configure(option: 'busyTimeout', value: number): unknown;
  exec(sql: string): Promise<void>;
  get<T = SqlRow>(sql: string, ...values: unknown[]): Promise<T | undefined>;
  all<T = SqlRow>(sql: string, ...values: unknown[]): Promise<T[]>;
  run(sql: string, ...values: unknown[]): Promise<MutationResult>;
  prepare(sql: string, options?: {integerMode: IntegerMode}): Promise<Statement>;
  iterate(sql: string, ...values: unknown[]): AsyncIterableIterator<SqlRow>;
  transaction<T>(action: (connection: Connection) => Promise<T>, options?: {mode?: 'deferred' | 'immediate' | 'exclusive'}): Promise<T>;
  backup(filename: string, destinationName?: string, sourceName?: string, filenameIsDestination?: boolean): Backup;
  close(): Promise<void>;
  interrupt(): void;
  observe?(rules: readonly SqlObservation[] | null): Promise<void>;
  /** Restricts the statements compiled from now on to one plugin's objects. */
  pluginPolicy?(policy: PluginDataPolicy | null): Promise<void>;
  /** Fixed public reasons supplied by an owned SQL producer, not user data. */
  declareErrorMessages?(messages: readonly string[]): Promise<void>;
}
export type ConnectionFactory = (filename: string, options?: {readonly extentAccount?: Account}) => Promise<Connection>;
