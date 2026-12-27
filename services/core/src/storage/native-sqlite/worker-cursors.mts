import type {TypedSqlRow, MutationResult, Statement, TextColumnStreamResult} from '../connection.mts';
import type {WorkerConnection} from './worker-connection.mts';
import {number, record} from './worker-protocol.mts';
import {row, rows, mutation, typedRow} from './worker-values.mts';
import {NativeSqliteError} from './types.mts';
import {statementCounter, statementCount} from './statement-status.mts';
import type {SharedReservation} from '@research-assistant/data-runtime';

export class WorkerStatement implements Statement, AsyncDisposable {
  private finalizing: Promise<void> | undefined;
  constructor(private readonly owner: WorkerConnection, private readonly token: number, readonly columns: readonly {readonly name: string}[], readonly readonly: boolean, readonly parameterCount: number) {}
  private execute(action: 'bind' | 'get' | 'getTyped' | 'all' | 'run' | 'reset', values: readonly unknown[] = [], array = false): Promise<unknown> {
    if (this.finalizing !== undefined) return Promise.reject(new NativeSqliteError(21, 'statement_finalized'));
    return this.owner.execute({op: 'statement', token: this.token, action, values, array});
  }
  async bind(...values: unknown[]): Promise<this> {await this.execute('bind', values); return this;}
  async getTyped(): Promise<TypedSqlRow | undefined> {return typedRow(await this.execute('getTyped'));}
  async streamTextColumn(descriptor: number, signal?: AbortSignal, maxBytes?: number): Promise<TextColumnStreamResult> {
    if (this.finalizing !== undefined) throw new NativeSqliteError(21, 'statement_finalized');
    const shared = new SharedArrayBuffer(4), state = new Int32Array(shared);
    const cancel = (): void => {Atomics.store(state, 0, 1);};
    signal?.addEventListener('abort', cancel, {once: true}); if (signal?.aborted) cancel();
    try {
      const result = await this.owner.executeColumnStream({op: 'streamTextColumn', token: this.token, descriptor, signal: shared,
        ...(maxBytes === undefined ? {} : {maxBytes})});
      if (signal?.aborted) throw new Error('SQLITE_COLUMN_STREAM_CANCELLED');
      if (!record(result) || typeof result.rows !== 'number' || !Number.isSafeInteger(result.rows) || result.rows < 0
        || typeof result.byteSize !== 'number' || !Number.isSafeInteger(result.byteSize) || result.byteSize < 0
        || typeof result.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(result.sha256)) throw new Error('SQLITE_COLUMN_STREAM_RESULT_INVALID');
      return {rows: result.rows, byteSize: result.byteSize, sha256: result.sha256};
    } finally {signal?.removeEventListener('abort', cancel);}
  }
  async status(counter: number, reset = false): Promise<number> {
    if (this.finalizing !== undefined) throw new NativeSqliteError(21, 'statement_finalized');
    statementCounter(counter);
    if (typeof reset !== 'boolean') throw new TypeError('SQLITE_STATEMENT_RESET_INVALID');
    return statementCount(await this.owner.execute({op: 'statementStatus', token: this.token, counter, reset}));
  }
  async get<T = Record<string, unknown>>(options?: {rowMode: 'array'}): Promise<T | undefined> {return row<T>(await this.execute('get', [], options?.rowMode === 'array'), options?.rowMode === 'array');}
  async all<T = Record<string, unknown>>(values?: readonly unknown[], options?: {rowMode: 'array'}): Promise<T[]> {return rows<T>(await this.execute('all', values === undefined ? [] : [values], options?.rowMode === 'array'), options?.rowMode === 'array');}
  async allArrays(values?: readonly unknown[]): Promise<unknown[][]> {return rows<unknown[]>(await this.execute('all', values === undefined ? [] : [values], true), true);}
  async run(...values: unknown[]): Promise<MutationResult> {return mutation(await this.execute('run', values));}
  async *iterate(...values: unknown[]): AsyncIterableIterator<Record<string, unknown>> {
    try {await this.bind(...values); for (;;) {const row = await this.get(); if (row === undefined) return; yield row;}}
    finally {await this.reset();}
  }
  async reset(): Promise<this> {await this.execute('reset'); return this;}
  finalize(): Promise<void> {return this.finalizing ??= this.owner.release({op: 'statement', token: this.token, action: 'finalize', values: [], array: false});}
  [Symbol.asyncDispose](): Promise<void> {return this.finalize();}
}
export class WorkerBackup implements AsyncDisposable {
  private readonly ready: Promise<number>;
  private readonly pendingReservations = new Set<SharedReservation>();
  private finishing: Promise<void> | undefined;
  constructor(private readonly owner: WorkerConnection, private readonly filename: string, private readonly filenameIsDestination = true) {
    this.ready = owner.execute({op: 'backup', filename, filenameIsDestination}).then(number);
    this.ready.catch(() => undefined);
  }
  async step(pages: number): Promise<boolean> {
    if (this.finishing !== undefined) throw new NativeSqliteError(21, 'backup_finished');
    const reservation = await this.owner.reserveBackupMaintenance();
    try {
      const value = await this.owner.execute({op: 'backupStep', token: await this.ready, pages});
      if (typeof value !== 'boolean') throw new Error('SQLITE_WORKER_BACKUP_RESULT_INVALID');
      if (this.filenameIsDestination) await this.owner.observeBackupDestination(this.filename);
      return value;
    } finally { await this.releaseReservation(reservation); }
  }
  finish(): Promise<void> {return this.finishing ??= this.ready.then(async token => {
    const reservation = await this.owner.reserveBackupMaintenance();
    try {await this.owner.release({op: 'backupFinish', token}); if (this.filenameIsDestination) await this.owner.observeBackupDestination(this.filename);}
    finally {await this.releaseReservation(reservation); await this.drainReservations();}
  });}
  private async releaseReservation(reservation: SharedReservation | undefined): Promise<void> {
    if (reservation === undefined) return;
    try {await reservation.close();} catch {this.pendingReservations.add(reservation);}
  }
  private async drainReservations(): Promise<void> {
    for (const reservation of [...this.pendingReservations]) {
      try {await reservation.close(); this.pendingReservations.delete(reservation);} catch { /* retry on a later finish */ }
    }
  }
  [Symbol.asyncDispose](): Promise<void> {return this.finish();}
}
