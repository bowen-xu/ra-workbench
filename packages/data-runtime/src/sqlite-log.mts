import {chmod, mkdir, stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {DataRuntimeError, validIdentity} from './contracts.mts';
import type {DurableLog, LogEntry, LogHead, Maintenance} from './contracts.mts';
import {migrateLogSchema} from './sqlite-log-schema.mts';
import {MAX_POSITION, decodeState, decodePosition, positionKey, validateEnvelope} from './envelope.mts';
import {LogError} from './error.mts';
import {Account, type Reservation} from './extent.mts';
import type {LogIoCounters} from './io-counters.mts';
import {SharedQuota, type SharedReservation} from './shared-quota.mts';

/** Finite SQL operations used by this producer. App-selected physical owners
 * can supply the same SQLite format without a dependency back to Core. */
export interface LogConnection {
  configure(option: 'integerMode', mode: 'mixed'): unknown;
  exec(sql: string): Promise<void>;
  get(sql: string, ...values: unknown[]): Promise<Record<string, unknown> | undefined>;
  all(sql: string, ...values: unknown[]): Promise<Record<string, unknown>[]>;
  run(sql: string, ...values: unknown[]): Promise<unknown>;
  transaction<T>(action: (connection: LogConnection) => Promise<T>): Promise<T>;
  backup(filename: string): {step(pages: number): Promise<boolean>; finish(): Promise<unknown>};
  close(): Promise<void>;
}
export type LogFaultPhase = 'beforeAppend' | 'afterAppendCommit' | 'beforeSyncCommit'
  | 'afterSyncCommit' | 'beforeCompactCommit' | 'afterCompactCommit';

export interface SqliteLogOptions {
  readonly epoch: string;
  readonly initialize?: 'fresh' | 'preparing';
  readonly pageSize?: 1024 | 4096;
  readonly maxManagedBytes?: number;
  readonly maintenanceReserveBytes?: number;
  readonly maintenanceBytes?: number;
  /** Optional physical extent ledger owned by the caller. It observes the
   * SQLite database, WAL and SHM files without taking a file lease. */
  readonly extentAccount?: Account;
  /** Optional persistent cross-process admission ledger. */
  readonly sharedQuota?: SharedQuota;
  /** Optional host physical connection. The log owns and closes its result. */
  readonly connectionFactory?: (filename: string) => Promise<LogConnection>;
  /** Test hooks surround actual native transactions and never replace storage. */
  readonly fault?: (phase: LogFaultPhase) => void | Promise<void>;
  /** Optional observer owned by a test/application benchmark; never owns the log. */
  readonly ioCounters?: LogIoCounters;
}

export interface MaterializedPrefixProof {
  readonly epoch: string;
  readonly position: bigint;
  readonly sqlDurablePosition: bigint;
  readonly retentionSafePosition: bigint;
  readonly migrationId: string;
  readonly snapshotSha256: string;
}

export interface MaterializedPrefixAnchor {
  readonly migrationId: string;
  readonly snapshotSha256: string;
  readonly position: bigint;
}

/** A separately paired WAL database stores the accepted recoverable suffix. */
export class SqliteLog implements DurableLog {
  private readonly connection: LogConnection;
  private readonly filename: string;
  private readonly options: SqliteLogOptions;
  private readonly maxManagedBytes: number;
  private readonly reserveBytes: number;
  private readonly maintenanceBytes: number;
  private pageSize = 4096;
  private poisoned = false;
  private closed = false;

  private constructor(connection: LogConnection, filename: string, options: SqliteLogOptions) {
    this.connection = connection;
    this.filename = filename;
    this.options = options;
    this.maxManagedBytes = options.maxManagedBytes ?? 256 * 1024 * 1024;
    this.reserveBytes = options.maintenanceReserveBytes ?? 16 * 1024 * 1024;
    this.maintenanceBytes = options.maintenanceBytes ?? 4 * 1024 * 1024;
  }

  static async open(filename: string, options: SqliteLogOptions): Promise<SqliteLog> {
    if (!validIdentity(options.epoch)) throw new DataRuntimeError('data_epoch_mismatch');
    const existed = await fileBytes(filename) !== undefined;
    if (!existed && options.initialize === undefined) throw new DataRuntimeError('data_missing_log');
    if (existed && options.initialize === 'fresh') throw new DataRuntimeError('data_invalid_pairing');
    await mkdir(path.dirname(filename), {recursive: true, mode: 0o700});
    const connection: LogConnection = await (options.connectionFactory ?? sqlite3.open)(filename);
    const owner = new SqliteLog(connection, filename, options);
    try {
      owner.validateOptions();
      connection.configure('integerMode', 'mixed');
      await connection.exec('pragma busy_timeout=0; pragma locking_mode=exclusive;');
      // EXCLUSIVE WAL mode keeps the SQLite file lock for this owner lifetime.
      await connection.exec('begin exclusive; commit;');
      const tables = await connection.all("select name from sqlite_master where type='table'");
      if (tables.length === 0 && options.initialize !== undefined) {
        // BEGIN EXCLUSIVE may already have initialized an empty SQLite header.
        // VACUUM applies page size and auto-vacuum before enabling the WAL.
        await connection.exec(`pragma journal_mode=delete; pragma page_size=${options.pageSize ?? 1024};
          pragma auto_vacuum=incremental; vacuum;`);
        await connection.exec('pragma journal_mode=wal; pragma synchronous=full;');
        await connection.transaction(async transaction => {
          await transaction.exec(`
            create table log_state (
              singleton integer primary key check(singleton=1), schema_version integer not null check(schema_version=1),
              epoch text not null, accepted integer not null check(accepted>=0),
              synced integer not null check(synced>=0 and synced<=accepted),
              compacted integer not null check(compacted>=0 and compacted<=accepted)
            );
            create table log_entries (position integer primary key check(position>0), payload blob not null,
              checksum blob not null check(length(checksum)=32));
          `);
          await transaction.run('insert into log_state values (1,1,?,0,0,0)', options.epoch);
        });
      } else if (!tables.some(row => row.name === 'log_state') || !tables.some(row => row.name === 'log_entries')
        || tables.some(row => !['log_state', 'log_entries', 'log_schema_migrations'].includes(String(row.name)))) {
        throw new DataRuntimeError('data_invalid_pairing');
      }
      await connection.exec('pragma journal_mode=wal; pragma synchronous=normal; pragma wal_autocheckpoint=0;');
      owner.pageSize = Number((await connection.get('pragma page_size'))?.page_size);
      await owner.refreshExtent();
      const head = await owner.head();
      if (head.epoch !== options.epoch || (options.initialize === 'preparing' && head.position !== 0n)) {
        throw new DataRuntimeError('data_epoch_mismatch');
      }
      await migrateLogSchema(connection);
      const row = await connection.get('select min(position) as first, max(position) as last, count(*) as count from log_entries');
      if (!row || BigInt(row.count as number | bigint) !== head.position - head.compacted
        || (head.position > head.compacted && (BigInt(row.first as number | bigint) !== head.compacted + 1n
          || BigInt(row.last as number | bigint) !== head.position))) {
        throw new DataRuntimeError('data_corrupt_log', {epoch: head.epoch, position: head.position});
      }
      await chmod(filename, 0o600);
      if (options.ioCounters !== undefined) {
        options.ioCounters.recordWriteAttempt(); options.ioCounters.recordWriteBytes(await owner.managedBytes());
        options.ioCounters.recordSyncAttempt();
      }
      return owner;
    } catch (cause) {
      await connection.close();
      if (cause instanceof DataRuntimeError) throw cause;
      throw new DataRuntimeError('data_log_open_failed', {epoch: options.epoch, cause});
    }
  }

  /** Restore only a proven FULL SQL prefix. Repeated recovery binds to its original identity. */
  static async restoreMaterializedPrefix(filename: string, proof: MaterializedPrefixProof): Promise<SqliteLog> {
    if (!validIdentity(proof.epoch) || !validIdentity(proof.migrationId)
      || !/^[0-9a-f]{64}$/.test(proof.snapshotSha256) || proof.position < 0n
      || proof.position > MAX_POSITION || proof.sqlDurablePosition < proof.position
      || proof.retentionSafePosition < proof.position) throw new DataRuntimeError('data_invalid_prefix_proof');
    const existed = await fileBytes(filename) !== undefined;
    const log = await SqliteLog.open(filename, {epoch: proof.epoch, ...(existed ? {} : {initialize: 'fresh' as const})});
    try {
      const anchor = await log.importAnchor();
      if (anchor) {
        if (anchor.migrationId !== proof.migrationId || anchor.snapshotSha256 !== proof.snapshotSha256
          || anchor.position !== proof.position) throw new DataRuntimeError('data_import_identity_conflict');
        return log;
      }
      const head = await log.head();
      if (head.position !== 0n || head.compacted !== 0n) throw new DataRuntimeError('data_invalid_prefix_proof');
      await log.connection.exec('pragma synchronous=full');
      await log.connection.transaction(async transaction => {
        await transaction.run(`update log_state set accepted=?,synced=?,compacted=?,import_position=?,
          import_migration_id=?,import_snapshot_sha256=? where singleton=1`, positionKey(proof.position), positionKey(proof.position),
        positionKey(proof.position), positionKey(proof.position), proof.migrationId, proof.snapshotSha256);
      });
      await log.connection.exec('pragma synchronous=normal');
      return log;
    } catch (cause) {
      await log.close();
      throw cause;
    }
  }

  async importAnchor(): Promise<MaterializedPrefixAnchor | undefined> {
    this.ensureReady();
    const row = await this.connection.get('select import_migration_id,import_snapshot_sha256,import_position from log_state where singleton=1');
    if (!row || row.import_migration_id === null) return undefined;
    if (typeof row.import_migration_id !== 'string' || !validIdentity(row.import_migration_id)
      || typeof row.import_snapshot_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.import_snapshot_sha256)) {
      throw new DataRuntimeError('data_corrupt_log');
    }
    return {migrationId: row.import_migration_id, snapshotSha256: row.import_snapshot_sha256,
      position: decodePosition(row.import_position)};
  }

  async head(): Promise<LogHead> {
    this.ensureReady();
    try {
      const row = await this.connection.get('select * from log_state where singleton=1');
      if (!row || typeof row.epoch !== 'string') throw new Error('invalid runtime state');
      return decodeState({schemaVersion: Number(row.schema_version), storeEpoch: row.epoch, acceptedPosition: decodePosition(row.accepted),
        syncedPosition: decodePosition(row.synced), compactedPosition: decodePosition(row.compacted)});
    } catch (cause) {this.poisoned = true; throw new DataRuntimeError('data_corrupt_log', {cause});}
  }

  async append(position: bigint, payload: Buffer, device: boolean): Promise<void> {
    this.ensureReady();
    const head = await this.head();
    if (position !== head.position + 1n || position > MAX_POSITION) {
      throw new DataRuntimeError('data_invalid_fence', {position});
    }
    // Reserve both database and WAL page growth before entering a native write.
    const reservation = (Math.ceil((payload.length + 32) / (this.pageSize - 64)) + 12) * this.pageSize * 2;
    if (await this.managedBytes() + reservation > this.maxManagedBytes - this.reserveBytes) {
      throw new DataRuntimeError('data_capacity_not_accepted', {epoch: head.epoch, position});
    }
    let extentReservation: Reservation | undefined;
    let sharedReservation: SharedReservation | undefined;
    try {
      sharedReservation = await this.options.sharedQuota?.reserve(BigInt(reservation), 'admission');
      extentReservation = this.options.extentAccount?.reserve(BigInt(reservation), 'admission');
    }
    catch (cause) {throw new DataRuntimeError('data_capacity_not_accepted', {epoch: head.epoch, position, cause});}
    try {
      this.options.ioCounters?.recordWriteAttempt();
      await this.options.fault?.('beforeAppend');
      if (device) await this.connection.exec('pragma synchronous=full');
      await this.connection.transaction(async transaction => {
        await transaction.run('insert into log_entries values (?, ?, ?)', positionKey(position), payload,
          createHash('sha256').update(payload).digest());
        await transaction.run('update log_state set accepted=?, synced=case when ? then ? else synced end',
          positionKey(position), device ? 1 : 0, positionKey(position));
      });
      await this.options.fault?.('afterAppendCommit');
      this.options.ioCounters?.recordWriteBytes(payload.length);
      await this.refreshExtent();
      if (device) await this.connection.exec('pragma synchronous=normal');
    } catch (cause) {
      this.options.ioCounters?.recordWriteError();
      this.poisoned = true;
      throw new DataRuntimeError('data_commit_unknown', {epoch: head.epoch, position, cause});
    } finally {extentReservation?.close(); await sharedReservation?.close();}
  }

  async readRange(start: bigint, records: number, bytes: number): Promise<readonly LogEntry[]> {
    this.ensureReady();
    if (start < 1n || start > MAX_POSITION || records < 1 || bytes < 1 || !Number.isSafeInteger(records) || !Number.isSafeInteger(bytes)) {
      throw new LogError('InvalidArgument', {reason: 'read bounds must be nonzero'});
    }
    const head = await this.head();
    if (start <= head.compacted) throw new LogError('Compacted');
    if (start > head.position) return [];
    try {
      const rows = await this.connection.all('select position,payload,checksum from log_entries where position>=? order by position limit ?', positionKey(start), records);
      const result: LogEntry[] = []; let used = 0;
      const end = start + BigInt(records) < head.position + 1n ? start + BigInt(records) : head.position + 1n;
      for (let position = start; position < end; position++) {
        const row = rows[result.length];
        if (!row || decodePosition(row.position) !== position) throw new LogError('Corrupt', {reason: 'retained entry is missing'});
        if (!(row.payload instanceof Uint8Array) || !(row.checksum instanceof Uint8Array)
          || !createHash('sha256').update(row.payload).digest().equals(row.checksum)) throw new LogError('Corrupt', {reason: 'retained entry checksum differs'});
        if (row.payload.length > bytes - used) {
          if (result.length === 0) throw new LogError('RecordTooLarge');
          break;
        }
        result.push(validateEnvelope({schemaVersion: 1, storeEpoch: head.epoch, position: decodePosition(row.position), payload: row.payload}, head, position));
        used += row.payload.length;
      }
      return result;
    } catch (cause) {
      if (!(cause instanceof LogError) || cause.kind !== 'RecordTooLarge') this.poisoned = true;
      throw cause instanceof LogError ? cause : new LogError('Engine', {operation: 'read entry', cause});
    }
  }

  async sync(): Promise<bigint> {
    const head = await this.head();
    if (head.synced === head.position && this.options.ioCounters === undefined) return head.position;
    try {
      this.options.ioCounters?.recordSyncAttempt();
      await this.connection.exec('pragma synchronous=full;');
      await this.connection.transaction(async transaction => {
        await transaction.run('update log_state set synced=accepted');
        await this.options.fault?.('beforeSyncCommit');
      });
      await this.options.fault?.('afterSyncCommit');
      await this.refreshExtent();
      await this.connection.exec('pragma synchronous=normal;');
      return head.position;
    } catch (cause) {
      this.options.ioCounters?.recordSyncError();
      this.poisoned = true;
      throw new DataRuntimeError('data_log_sync_unknown', {epoch: head.epoch, position: head.position, cause});
    }
  }

  async compact(through: bigint): Promise<void> {
    const head = await this.head();
    if (through < head.compacted || through > head.position) throw new DataRuntimeError('data_invalid_fence');
    if (through === head.compacted) return;
    try {
      await this.connection.exec('pragma synchronous=full');
      await this.connection.transaction(async transaction => {
        await transaction.run('delete from log_entries where position<=?', positionKey(through));
        await transaction.run('update log_state set compacted=?,synced=accepted', positionKey(through));
        await this.options.fault?.('beforeCompactCommit');
      });
      await this.options.fault?.('afterCompactCommit');
      await this.connection.exec('pragma incremental_vacuum; pragma wal_checkpoint(truncate); pragma synchronous=normal;');
      await this.refreshExtent();
    } catch (cause) {
      this.poisoned = true;
      throw new DataRuntimeError('data_reclaim_unknown', {epoch: head.epoch, position: through, cause});
    }
  }

  path(): string {return this.filename;}

  /** A held owner produces a self-contained native SQLite backup, including its WAL suffix. */
  async backup(destination: string): Promise<void> {
    this.ensureReady();
    const backup = this.connection.backup(destination);
    try {
      let complete = false;
      while (!complete) {
        let reservation: SharedReservation | undefined;
        try {
          reservation = await this.options.sharedQuota?.reserve(BigInt(256 * this.pageSize), 'maintenance');
          complete = await backup.step(256);
          await this.observeSharedFileSet(destination);
        } finally { await reservation?.close(); }
        if (!complete) await new Promise<void>(resolve => setTimeout(resolve, 5));
      }
    } finally {await backup.finish();}
    await chmod(destination, 0o600);
    const {open} = await import('node:fs/promises');
    const file = await open(destination, 'r+');
    try {await file.sync();} finally {await file.close();}
    await this.observeSharedFileSet(destination);
  }

  async managedBytes(): Promise<number> {
    const sizes = await Promise.all(['', '-wal', '-shm'].map(suffix => fileBytes(this.filename + suffix)));
    return sizes.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  }

  async maintenanceDue(): Promise<boolean> {
    return await this.managedBytes() >= this.maintenanceBytes;
  }

  async maintenanceHint(): Promise<{due: boolean; extent: number; stepBytes: number}> {
    const extent = await this.managedBytes();
    return {due: extent >= this.maintenanceBytes, extent, stepBytes: this.maintenanceBytes};
  }

  async purge(): Promise<Maintenance> {
    this.ensureReady();
    try {
      await this.connection.exec('pragma incremental_vacuum; pragma wal_checkpoint(truncate);');
      await this.refreshExtent();
      let logicalBytes = 0;
      let bytesOnDisk = 0;
      let files = 0;
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          const metadata = await stat(this.filename + suffix);
          files++;
          logicalBytes += metadata.size;
          bytesOnDisk += Math.max(metadata.size, metadata.blocks * 512);
        } catch (cause) {
          if (typeof cause !== 'object' || cause === null || !('code' in cause) || cause.code !== 'ENOENT') throw cause;
        }
      }
      return {compactionSuggested: await this.maintenanceDue(), logicalBytes, bytesOnDisk, files};
    } catch (cause) {
      this.poisoned = true;
      throw new DataRuntimeError('data_reclaim_unknown', {phase: 'purge', cause});
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.connection.close();
  }

  private ensureReady(): void {
    if (this.poisoned) throw new DataRuntimeError('data_recovery_required');
    if (this.closed) throw new DataRuntimeError('data_owner_closed');
  }

  private validateOptions(): void {
    if (![this.maxManagedBytes, this.reserveBytes, this.maintenanceBytes].every(Number.isSafeInteger)
      || this.maintenanceBytes < 1024 || this.reserveBytes < 128 * 1024
      || this.maxManagedBytes <= this.reserveBytes + 128 * 1024) {
      throw new DataRuntimeError('data_invalid_configuration');
    }
  }
  private async refreshExtent(): Promise<void> {
    const account = this.options.extentAccount;
    if (account === undefined && this.options.sharedQuota === undefined) return;
    for (const suffix of ['', '-wal', '-shm']) {
      const filename = this.filename + suffix, bytes = BigInt(await fileBytes(filename) ?? 0);
      account?.observe(filename, bytes);
      await this.options.sharedQuota?.observe(filename, bytes);
    }
  }
  private async observeSharedFileSet(filename: string): Promise<void> {
    const quota = this.options.sharedQuota; if (quota === undefined) return;
    for (const suffix of ['', '-wal', '-shm']) {
      const target = filename + suffix;
      await quota.observe(target, BigInt(await fileBytes(target) ?? 0));
    }
  }
}

async function fileBytes(filename: string): Promise<number | undefined> {
  try {
    return (await stat(filename)).size;
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return undefined;
    throw cause;
  }
}
