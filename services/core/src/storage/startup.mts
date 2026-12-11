import type {RaftLog} from '@research-assistant/data-runtime/raft';
import {Database} from '../data-interface/database.mts';
import {register as registerOperationIdentity} from '../data-interface/operation-identity.mts';
import {registerProjectionFunctions} from '../notes/projection-functions.mts';
import type {ProjectionRuntime} from '../notes/projection-functions.mts';
import type {Connection} from './connection.mts';
import {StorageError} from './error.mts';
import {tableExists, verifyRecordedMigrationChecksum} from './integrity.mts';
import {BASELINE_VERSION, MIGRATIONS, PRE_RESET_080_VERSION} from './migrations.mts';
import {registerFunctions} from './schema-compat.mts';
import * as terminalQueue from './startup-terminal-queue.mts';

export async function prepare(connection: Connection, filename: string, locked?: RaftLog, projectionRuntime?: ProjectionRuntime): Promise<{connection: Connection; log?: RaftLog}> {
  const versions = await appliedVersions(connection); validateKnownVersions(versions);
  if (!locked) return {connection};
  await validatePairedSchema(connection, versions);
  try {
    await registerProjectionFunctions(connection, projectionRuntime); registerFunctions(connection); registerOperationIdentity(connection);
    await connection.exec('pragma foreign_keys = on; pragma journal_mode = wal; pragma synchronous = full;');
    await terminalQueue.prepare(connection, versions);
  } catch (cause) {
    const cleanup: unknown[] = [];
    if (connection.open) try {await connection.close();} catch (error) {cleanup.push(error);}
    try {await locked.close();} catch (error) {cleanup.push(error);}
    if (cleanup.length > 0) throw new StorageError('Database', 'DATA_RUNTIME_STARTUP_SETUP_CLEANUP_FAILED', new AggregateError([cause, ...cleanup]));
    if (cause instanceof StorageError) throw cause;
    throw new StorageError('Database', 'DATA_RUNTIME_STARTUP_SETUP_FAILED', cause);
  }
  return Database.prepareSchemaMigration(connection, filename, locked);
}
export async function appliedVersions(connection: Connection): Promise<number[]> {
  if (!await tableExists(connection, 'schema_migrations')) return [];
  return (await connection.all('select version from schema_migrations order by version')).map(row => Number(row.version));
}
export function isPreReset080Versions(versions: readonly number[]): boolean {
  if (versions.length === 0) return false;
  if (versions.includes(BASELINE_VERSION)) return false;
  if (versions.at(-1) !== PRE_RESET_080_VERSION) return false;
  return versions.every(version => Number.isInteger(version) && version >= 1 && version <= PRE_RESET_080_VERSION);
}
export function validateKnownVersions(versions: readonly number[]): void {
  if (isPreReset080Versions(versions)) return;
  validateKnownVersionsAgainst(versions, MIGRATIONS);
}
export function validateKnownVersionsAgainst(versions: readonly number[], known: readonly {version: number}[]): void {
  for (const version of versions) if (!known.some(migration => migration.version === version)) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_UNKNOWN_VERSION: version=' + version);
}
export async function validatePairedSchema(connection: Connection, versions: readonly number[]): Promise<void> {
  if (isPreReset080Versions(versions)) {
    if (!await tableExists(connection, 'migration_checksums')) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUMS_MISSING: paired schema requires recorded checksums');
    for (const version of versions) {
      const row = await connection.get('select sha256 from migration_checksums where version=?1', version);
      if (!row) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUM_MISSING: version=' + version);
      if (typeof row.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(row.sha256)) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUM_INVALID: version=' + version);
    }
    return;
  }
  if (versions.length === 0 || versions[0] !== BASELINE_VERSION || JSON.stringify(MIGRATIONS.slice(0, versions.length).map(value => value.version)) !== JSON.stringify(versions)) {
    throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_INCOMPLETE_PREFIX: paired schema requires a known prefix starting at baseline version ' + BASELINE_VERSION);
  }
  if (!await tableExists(connection, 'migration_checksums')) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUMS_MISSING: paired schema requires recorded checksums');
  for (const {version, sql} of MIGRATIONS.slice(0, versions.length)) {
    const row = await connection.get('select sha256 from migration_checksums where version=?1', version);
    if (!row) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUM_MISSING: version=' + version);
    if (typeof row.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(row.sha256)) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUM_INVALID: version=' + version);
    try {await verifyRecordedMigrationChecksum(connection, version, sql);} catch (cause) {
      throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_CHECKSUM_MISMATCH', cause);
    }
  }
}
