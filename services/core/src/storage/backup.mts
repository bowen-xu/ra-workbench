import {randomUUID} from 'node:crypto';
import {chmod, mkdir, open, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout} from 'node:timers/promises';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RaftLog} from '@research-assistant/data-runtime/raft';
import type {Connection} from './connection.mts';
import {StorageError} from './error.mts';
import {BASELINE_VERSION, MIGRATIONS, PRE_RESET_080_VERSION} from './migrations.mts';

export async function backupBeforePendingMigrationsLocked(connection: Connection, directory: string, log?: RaftLog): Promise<string | undefined> {
  return backupBeforeVersion(connection, directory, log, MIGRATIONS.at(-1)?.version ?? 0);
}
export async function backupPairForNextSchemaTest(connection: Connection, directory: string, log: RaftLog): Promise<string | undefined> {
  return backupBeforeVersion(connection, directory, log, (MIGRATIONS.at(-1)?.version ?? 0) + 1);
}
export async function backupBeforeVersion(connection: Connection, directory: string, log: RaftLog | undefined, latest: number): Promise<string | undefined> {
  const table = await connection.get("select exists(select 1 from sqlite_master where type = 'table' and name = 'schema_migrations') as present");
  const current = table?.present === 1 ? Number((await connection.get('select coalesce(max(version),0) as version from schema_migrations'))?.version) : 0;
  if (table?.present === 1 && current === PRE_RESET_080_VERSION) {
    const hasBaseline = await connection.get('select exists(select 1 from schema_migrations where version = ?1) as present', BASELINE_VERSION);
    if (hasBaseline?.present !== 1) return writeMigrationBackup(connection, directory, log, 'v' + current + '-to-v' + latest);
  }
  if (current >= latest) return undefined;
  return writeMigrationBackup(connection, directory, log, 'v' + current + '-to-v' + latest);
}
/** Before a plugin's pending migrations, when Core had none to back up. */
export async function backupBeforePluginMigrationsLocked(connection: Connection, directory: string, log: RaftLog | undefined, pluginId: string): Promise<string> {
  return writeMigrationBackup(connection, directory, log, 'plugin-' + pluginId.replace(/[^a-z0-9_-]/gu, '_'));
}
async function writeMigrationBackup(connection: Connection, directory: string, log: RaftLog | undefined, label: string): Promise<string> {
  await mkdir(directory, {recursive: true, mode: 0o700}); await chmod(directory, 0o700);
  const timestamp = (await connection.get("select strftime('%Y%m%dT%H%M%fZ', 'now') as timestamp"))?.timestamp;
  if (typeof timestamp !== 'string') throw new StorageError('Database', 'BACKUP_CLOCK_INVALID');
  const filename = path.join(directory, 'pre-migration-' + label + '-' + timestamp + '-' + randomUUID() + '.sqlite3');
  await snapshotConnection(connection, filename);
  const destination = await sqlite3.open(filename);
  try {await destination.exec('pragma wal_checkpoint(truncate);'); await chmod(filename, 0o600); await backupLogPair(destination, filename, log);}
  finally {await destination.close();}
  return filename;
}
export async function snapshotConnection(connection: Connection, filename: string): Promise<void> {
  const backup = connection.backup(filename);
  try {while (!await backup.step(256)) await setTimeout(5);} finally {await backup.finish();}
  const file = await open(filename, 'r+'); try {await file.chmod(0o600); await file.sync();} finally {await file.close();}
}
export async function backupLogPair(database: Connection, sqlPath: string, log?: RaftLog): Promise<void> {
  const paired = await database.get("select exists(select 1 from sqlite_master where name='data_runtime_state') as present");
  if (paired?.present !== 1) return;
  const row = await database.get('select schema_version,epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
  if (!row) return;
  if (!log) throw new StorageError('MigrationIntegrity', 'paired backup requires exclusive log ownership');
  const head = await log.head(); const position = BigInt(String(row.materialized_position));
  if (row.schema_version !== 1 || head.epoch === '00000000-0000-0000-0000-000000000000' || head.epoch !== row.epoch
    || position > head.position || position < head.compacted) throw new StorageError('MigrationIntegrity', 'backup SQL snapshot does not match retained log prefix');
  const preparing = row.bootstrap_state === 'preparing' && position === 0n && head.position === 0n && head.compacted === 0n;
  if (row.bootstrap_state !== 'ready' && !preparing) throw new StorageError('MigrationIntegrity', 'paired backup requires a ready log or a proven empty preparing pair');
  const destination = replaceExtension(sqlPath, '.raft');
  await log.backup(destination);
  const manifest = {schemaVersion: 1n, epoch: head.epoch, materializedPosition: position, acceptedPosition: head.position,
    sqlite: path.basename(sqlPath), raftDirectory: path.basename(destination), complete: true};
  const filename = replaceExtension(sqlPath, '.pair.json'); const pending = replaceExtension(sqlPath, '.pair.pending');
  await writeFile(pending, encodeJsonValue(manifest), {mode: 0o600});
  const file = await open(pending, 'r+'); try {await file.sync();} finally {await file.close();}
  await rename(pending, filename);
  const parent = await open(path.dirname(sqlPath), 'r'); try {await parent.sync();} finally {await parent.close();}
}
function replaceExtension(filename: string, extension: string): string {return filename.slice(0, filename.length - path.extname(filename).length) + extension;}
