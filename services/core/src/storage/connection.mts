import type {SqlFunctions} from './sql-functions.mts';
import type {SqlObservation} from './sql-authorizer.mts';

export type IntegerMode = 'number' | 'bigint' | 'mixed';
export type SqlRow = Record<string, unknown>;
export type SqlBindValue = string | number | bigint | boolean | null | undefined | Uint8Array | ArrayBuffer | DataView | Date | RegExp;
export interface MutationResult {
  readonly lastID: number | bigint;
  readonly changes: number;
}
export interface Statement {
  readonly columns: readonly {readonly name: string}[] | undefined;
  readonly readonly: boolean | undefined;
  readonly parameterCount: number | undefined;
  bind(...values: unknown[]): Promise<unknown>;
  get(): Promise<SqlRow | undefined>;
  get(options: {rowMode: 'array'}): Promise<SqlRow | unknown[] | undefined>;
  all(): Promise<SqlRow[]>;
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
  /** Fixed public reasons supplied by an owned SQL producer, not user data. */
  declareErrorMessages?(messages: readonly string[]): Promise<void>;
}
export type ConnectionFactory = (filename: string) => Promise<Connection>;
