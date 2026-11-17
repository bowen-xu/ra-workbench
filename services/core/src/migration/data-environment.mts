import path from 'node:path';
import {realpath} from 'node:fs/promises';
import sqlite3 from '@appthreat/sqlite3';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {acquireEnvironmentLease} from './environment-lease.mts';
import {decimal, identity, MigrationError, sha256} from './contracts.mts';
import type {DataEnvironmentMarker} from './contracts.mts';
import {readJson, relativeFile} from './files.mts';

export interface DataEnvironmentLease {
  readonly root: string;
  readonly directory: string;
  readonly database: string;
  readonly log: string;
  readonly marker: DataEnvironmentMarker;
  close(): Promise<void>;
}

/** Normal Core startup uses only the TypeScript marker and native SQLite stores. */
export async function openDataEnvironment(root: string): Promise<DataEnvironmentLease> {
  const lease = await acquireEnvironmentLease(root);
  try {return await resolvePublishedEnvironment(lease);} catch (cause) {await lease.close(); throw cause;}
}

export async function resolvePublishedEnvironment(lease: {root: string; close(): Promise<void>}): Promise<DataEnvironmentLease> {
  const marker = decodeEnvironmentMarker(await readJson(path.join(lease.root, '.data-environment.json')));
  const directory = await realpath(path.join(lease.root, marker.generation));
  if (!directory.startsWith(lease.root + path.sep)) throw new MigrationError('data_migration_unsafe_path', marker.migrationId);
  const filename = path.join(directory, 'research-assistant.sqlite3');
  const database = await sqlite3.open(filename, {mode: sqlite3.OPEN_READONLY});
  database.configure('integerMode', 'mixed');
  let materialized = 0n;
  try {
    const row = await database.get('select * from data_runtime_environments where singleton=1');
    if (row?.format_version !== 1 || row.minimum_writer_generation !== 1 || row.migration_id !== marker.migrationId
      || row.epoch !== marker.epoch || row.state !== 'active' || row.generation_directory !== marker.generation
      || row.snapshot_sha256 !== marker.snapshotSha256 || String(row.accepted_position) !== marker.accepted) {
      throw new MigrationError('data_environment_marker_mismatch', marker.migrationId);
    }
    const state = await database.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
    if (state?.epoch !== marker.epoch || state.bootstrap_state !== 'ready'
      || !decimal(String(state.materialized_position))) throw new MigrationError('data_environment_prefix_mismatch', marker.migrationId);
    materialized = BigInt(String(state.materialized_position));
  } finally {await database.close();}
  const logFile = path.join(directory, 'data-log.sqlite');
  const log = await SqliteLog.open(logFile, {epoch: marker.epoch});
  try {
    const head = await log.head();
    const anchor = await log.importAnchor();
    if (head.position < BigInt(marker.accepted) || materialized > head.position || materialized < head.compacted
      || anchor?.migrationId !== marker.migrationId
      || anchor.position !== BigInt(marker.accepted) || anchor.snapshotSha256 !== marker.snapshotSha256) {
      throw new MigrationError('data_environment_prefix_mismatch', marker.migrationId);
    }
  } finally {await log.close();}
  return {root: lease.root, directory, database: filename, log: logFile, marker, close: lease.close};
}

export function decodeEnvironmentMarker(value: unknown): DataEnvironmentMarker {
  if (value === undefined) throw new MigrationError('data_environment_migration_required');
  if (typeof value !== 'object' || value === null || !('formatVersion' in value) || value.formatVersion !== 1
    || !('writerGeneration' in value) || value.writerGeneration !== 1 || !('migrationId' in value) || !identity(value.migrationId)
    || !('epoch' in value) || !identity(value.epoch) || !('generation' in value) || typeof value.generation !== 'string'
    || value.generation !== 'generations/' + value.migrationId || !relativeFile(value.generation)
    || !('accepted' in value) || !decimal(value.accepted) || !('manifestSha256' in value) || !sha256(value.manifestSha256)
    || !('snapshotSha256' in value) || !sha256(value.snapshotSha256)) throw new MigrationError('data_environment_marker_invalid');
  return value as DataEnvironmentMarker;
}
