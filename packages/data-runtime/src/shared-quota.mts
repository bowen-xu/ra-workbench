import {randomUUID} from 'node:crypto';
import {mkdir, open, type FileHandle} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {acquireOwnedFileLock} from '@research-assistant/node-runtime/file-lock';

const CONTROL_BYTES = 64n * 1024n;
const RESERVATION_TTL_MS = 30_000;
type SharedConnection = Awaited<ReturnType<typeof sqlite3.open>>;

export type SharedQuotaKind = 'admission' | 'maintenance';

export interface SharedQuotaOptions {
  readonly filename: string;
  readonly hardLimitBytes: bigint;
  readonly maintenanceReserveBytes: bigint;
}

export interface SharedQuotaUsage {
  readonly managedFileExtentBytes: bigint;
  readonly reservedBytes: bigint;
  readonly hardLimitBytes: bigint;
  readonly maintenanceReserveBytes: bigint;
}

/**
 * Cross-process admission ledger for physical SQLite/log extents.
 *
 * Account remains the synchronous, process-local extent owner. This producer
 * is deliberately separate: SQLite serializes ledger transactions, while
 * reservation rows carry a PID and short lease so a crashed process cannot
 * permanently consume the shared admission budget.
 */
export class SharedQuota implements AsyncDisposable {
  private readonly connection: SharedConnection;
  private readonly lockFilename: string;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private constructor(connection: SharedConnection, readonly options: SharedQuotaOptions, lockFilename: string) {
    this.connection = connection;
    this.lockFilename = lockFilename;
  }

  static async open(options: SharedQuotaOptions): Promise<SharedQuota> {
    if (!path.isAbsolute(options.filename) || options.hardLimitBytes <= CONTROL_BYTES
      || options.maintenanceReserveBytes < 0n || options.maintenanceReserveBytes >= options.hardLimitBytes - CONTROL_BYTES) {
      throw new TypeError('SHARED_QUOTA_OPTIONS_INVALID');
    }
    await mkdir(path.dirname(options.filename), {recursive: true, mode: 0o700});
    const lockFilename = `${options.filename}.lock`;
    // SQLite can expose a partially-created header when several independent
    // processes concurrently run the first open/PRAGMA/schema sequence. The
    // lock is only held for initialization; normal operations take it per
    // transaction below, so independent quota owners still make progress.
    const initializationLock = await acquireOwnedFileLock(open(lockFilename, 'a+', 0o600), 'exclusive');
    let connection: SharedConnection | undefined;
    try {
      connection = await sqlite3.open(options.filename);
      connection.configure('integerMode', 'mixed');
      await connection.exec('pragma busy_timeout=5000; pragma journal_mode=wal; pragma synchronous=full;');
      await connection.exec(`create table if not exists shared_quota_state (
        singleton integer primary key check(singleton=1), hard_limit text not null,
        maintenance_reserve text not null
      );
      create table if not exists shared_quota_files (
        filename text primary key, bytes text not null check(bytes >= '0')
      );
      create table if not exists shared_quota_reservations (
        reservation_id text primary key, pid integer not null, bytes text not null,
        kind text not null check(kind in ('admission','maintenance')), expires_at integer not null
      );`);
      await connection.transaction(async transaction => {
        const current = await transaction.get('select hard_limit,maintenance_reserve from shared_quota_state where singleton=1');
        if (current === undefined) {
          await transaction.run('insert into shared_quota_state values (1,?,?)', options.hardLimitBytes.toString(), options.maintenanceReserveBytes.toString());
        } else if (String(current.hard_limit) !== options.hardLimitBytes.toString()
          || String(current.maintenance_reserve) !== options.maintenanceReserveBytes.toString()) {
          throw new Error('SHARED_QUOTA_CONFIGURATION_MISMATCH');
        }
      });
      return new SharedQuota(connection, options, lockFilename);
    } catch (cause) {
      await connection?.close();
      throw cause;
    } finally {
      await initializationLock.close();
    }
  }

  async observe(filename: string, bytes: bigint): Promise<void> {
    return this.exclusive(async () => {
      this.ensureOpen();
      if (!path.isAbsolute(filename) || bytes < 0n) throw new TypeError('SHARED_QUOTA_OBSERVATION_INVALID');
      await this.connection.transaction(async transaction => {
        await this.prune(transaction);
        await transaction.run('insert into shared_quota_files(filename,bytes) values(?,?) on conflict(filename) do update set bytes=excluded.bytes',
          filename, bytes.toString());
      });
    });
  }

  async remove(filename: string): Promise<void> {
    return this.exclusive(async () => {
      this.ensureOpen();
      await this.connection.run('delete from shared_quota_files where filename=?', filename);
    });
  }

  async usage(): Promise<SharedQuotaUsage> {
    return this.exclusive(async () => {
      this.ensureOpen();
      return this.connection.transaction(async transaction => {
        await this.prune(transaction);
        const row = await transaction.get(`select
          (select coalesce(sum(cast(bytes as integer)),0) from shared_quota_files) as used,
          (select coalesce(sum(cast(bytes as integer)),0) from shared_quota_reservations) as reserved`);
        return {managedFileExtentBytes: BigInt(String(row?.used ?? 0)), reservedBytes: CONTROL_BYTES + BigInt(String(row?.reserved ?? 0)),
          hardLimitBytes: this.options.hardLimitBytes, maintenanceReserveBytes: this.options.maintenanceReserveBytes};
      });
    });
  }

  async reserve(bytes: bigint, kind: SharedQuotaKind): Promise<SharedReservation> {
    return this.exclusive(async () => {
      this.ensureOpen();
      if (bytes < 0n) throw new RangeError('SHARED_QUOTA_RESERVATION_NEGATIVE');
      const id = randomUUID(), expires = Date.now() + RESERVATION_TTL_MS;
      await this.connection.transaction(async transaction => {
        await this.prune(transaction);
        const limit = kind === 'admission' ? this.options.hardLimitBytes - this.options.maintenanceReserveBytes : this.options.hardLimitBytes;
        const row = await transaction.get(`select
          (select coalesce(sum(cast(bytes as integer)),0) from shared_quota_files) as used,
          (select coalesce(sum(cast(bytes as integer)),0) from shared_quota_reservations) as reserved`);
        const used = BigInt(String(row?.used ?? 0)), reserved = BigInt(String(row?.reserved ?? 0));
        if (used + CONTROL_BYTES + reserved + bytes > limit) throw new SharedQuotaError(used, CONTROL_BYTES + reserved, bytes, limit);
        await transaction.run('insert into shared_quota_reservations values(?,?,?,?,?)', id, process.pid, bytes.toString(), kind, expires);
      });
      return new SharedReservation(this, id);
    });
  }

  async release(id: string): Promise<void> {
    return this.exclusive(async () => {
      if (this.closed) return;
      await this.connection.run('delete from shared_quota_reservations where reservation_id=?', id);
    });
  }

  async [Symbol.asyncDispose](): Promise<void> { await this.close(); }
  async close(): Promise<void> { if (!this.closed) { this.closed = true; await this.tail; await this.connection.close(); } }

  private exclusive<Value>(action: () => Promise<Value>): Promise<Value> {
    const result = this.tail.then(async () => {
      const lock = await acquireOwnedFileLock(open(this.lockFilename, 'a+', 0o600), 'exclusive');
      try {return await action();} finally {await closeLock(lock);}
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async prune(transaction: SharedConnection): Promise<void> {
    const rows = await transaction.all('select reservation_id,pid,expires_at from shared_quota_reservations');
    const now = Date.now();
    for (const row of rows) {
      const pid = Number(row.pid), expires = Number(row.expires_at);
      let alive = false;
      if (Number.isInteger(pid) && pid > 0 && pid === process.pid) alive = true;
      else if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
      if (!alive || expires <= now) await transaction.run('delete from shared_quota_reservations where reservation_id=?', String(row.reservation_id));
    }
  }

  private ensureOpen(): void { if (this.closed) throw new Error('SHARED_QUOTA_CLOSED'); }
}

async function closeLock(lock: FileHandle): Promise<void> {
  try {await lock.close();} catch { /* preserve the operation's original result */ }
}

export class SharedQuotaError extends Error {
  constructor(readonly used: bigint, readonly reserved: bigint, readonly requested: bigint, readonly limit: bigint) {
    super(`shared_log_extent_quota: used=${used}, reserved=${reserved}, requested=${requested}, limit=${limit}`);
    this.name = 'SharedQuotaError';
  }
}

export class SharedReservation {
  private released = false;
  constructor(private readonly owner: SharedQuota, readonly id: string) {}
  async close(): Promise<void> { if (!this.released) { await this.owner.release(this.id); this.released = true; } }
}
