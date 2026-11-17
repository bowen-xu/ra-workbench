import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from './connection.mts';
import {StorageError} from './error.mts';
import {applyMigration} from './migration-execution.mts';
import {MIGRATIONS} from './migrations.mts';

export async function prepare(connection: Connection, versions: readonly number[]): Promise<void> {
  if (versions.at(-1) !== 213) return;
  const migration = MIGRATIONS[versions.length]; if (!migration) return;
  if (migration.version !== 215) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_COMPATIBILITY_EDGE_CHANGED: expected 213 to 215');
  const actual = await connection.get("select sql from sqlite_schema where type='trigger' and name=?1 and tbl_name='agent_journal_records'", 'agent_terminal_queue_pause');
  if (actual?.sql !== await deployedTrigger()) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_TERMINAL_TRIGGER_MISMATCH: deployed 213 trigger changed');
  await applyMigration(connection, migration.version, migration.sql);
}
export async function deployedTrigger(): Promise<string> {
  const migration = MIGRATIONS.find(value => value.version === 94);
  if (!migration) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_TERMINAL_SOURCE_MISSING');
  const prefix = 'create trigger agent_terminal_queue_pause'; const index = migration.sql.indexOf(prefix);
  if (index < 0) throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_TERMINAL_SOURCE_INVALID');
  const reference = await sqlite3.open(':memory:');
  try {
    await reference.exec('create table agent_items(conversation_id text,payload_json text); create table agent_input_queues(conversation_id text primary key,revision integer,snapshot_json text);');
    await reference.exec(migration.sql.slice(index));
    await reference.exec('alter table agent_items rename to agent_journal_records;');
    const row = await reference.get("select sql from sqlite_schema where type='trigger' and name=?1", 'agent_terminal_queue_pause');
    if (typeof row?.sql !== 'string') throw new StorageError('MigrationIntegrity', 'DATA_RUNTIME_MIGRATION_TERMINAL_SOURCE_INVALID');
    return row.sql;
  } finally {await reference.close();}
}
