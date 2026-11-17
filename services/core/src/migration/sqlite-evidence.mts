import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import sqlite3 from '@appthreat/sqlite3';
import {MigrationError} from './contracts.mts';
import type {LegacyExportManifest} from './contracts.mts';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;
export interface TableEvidence {readonly name: string; readonly columns: readonly string[]; readonly rows: string; readonly sha256: string;}
const migrationSql = await readFile(new URL('./0233_typescript_data_environment.sql', import.meta.url), 'utf8');
export const environmentMigrationSha256 = createHash('sha256').update(migrationSql).digest('hex');

/** Physical values are framed with their SQLite type. Text bytes remain hex-encoded. */
export async function inspectSnapshot(filename: string, excludeEnvironmentMigration = false): Promise<readonly TableEvidence[]> {
  const database = await sqlite3.open(filename, {mode: sqlite3.OPEN_READONLY});
  database.configure('integerMode', 'bigint');
  try {
    const tables = await database.all("select name from sqlite_schema where type='table' and name not like 'sqlite_%' order by name");
    const result: TableEvidence[] = [];
    for (const table of tables) {
      const name = String(table.name);
      if (excludeEnvironmentMigration && name === 'data_runtime_environments') continue;
      const columns = (await database.all('pragma table_info(' + quote(name) + ')')).map(row => String(row.name));
      const fields = columns.flatMap((column, index) => [
        `typeof(${quote(column)}) as ${quote('type' + index)}`,
        `case when typeof(${quote(column)})='text' then hex(cast(${quote(column)} as blob)) else ${quote(column)} end as ${quote('value' + index)}`,
      ]);
      const withoutRowid = await database.get("select wr from pragma_table_list where name=? and schema='main'", name);
      const order = withoutRowid?.wr === 1n ? columns.map(quote).join(',') : 'rowid';
      const hash = createHash('sha256');
      let rows = 0n;
      const filter = excludeEnvironmentMigration && ['schema_migrations', 'migration_checksums'].includes(name)
        ? ' where version<>233' : '';
      for await (const row of database.iterate(`select ${fields.join(',')} from ${quote(name)}${filter} order by ${order}`)) {
        const values = columns.map((_, index) => typedValue(row['type' + index], row['value' + index]));
        hash.update(JSON.stringify(values) + '\n');
        rows++;
      }
      result.push({name, columns, rows: rows.toString(), sha256: hash.digest('hex')});
    }
    if ((await database.all('pragma foreign_key_check')).length !== 0) throw new MigrationError('data_migration_foreign_key_violation');
    return result;
  } finally {await database.close();}
}

export async function applyEnvironmentMigration(filename: string, manifest: LegacyExportManifest, generation: string): Promise<void> {
  const database = await sqlite3.open(filename);
  database.configure('integerMode', 'mixed');
  try {
    await database.exec('pragma foreign_keys=on; pragma journal_mode=wal; pragma synchronous=full;');
    const present = await database.get('select sha256 from migration_checksums where version=233');
    if (present) {
      if (present.sha256 !== environmentMigrationSha256) throw new MigrationError('data_migration_checksum_mismatch', manifest.migrationId);
      await verifyEnvironmentRow(database, manifest, generation, 'active');
      return;
    }
    await database.transaction(async transaction => {
      await transaction.exec(migrationSql);
      await transaction.run("insert into data_runtime_environments values(1,1,1,?,?,?,?,?,?,'active')",
        manifest.migrationId, manifest.epoch, manifest.sourceSchemaVersion, BigInt(manifest.accepted),
        manifest.snapshot.sha256, generation);
      await transaction.run("insert into schema_migrations values(233,strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
      await transaction.run("insert into migration_checksums values(233,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))", environmentMigrationSha256);
    });
    const checkpoint = await database.get('pragma wal_checkpoint(full)');
    if (checkpoint?.busy !== 0) throw new MigrationError('data_migration_sql_not_durable', manifest.migrationId);
  } finally {await database.close();}
}

export async function verifySourceRetired(filename: string, manifest: LegacyExportManifest, generation: string): Promise<void> {
  const database = await sqlite3.open(filename, {mode: sqlite3.OPEN_READONLY});
  database.configure('integerMode', 'mixed');
  try {await verifyEnvironmentRow(database, manifest, generation, 'retired');} finally {await database.close();}
}

export async function verifyTargetSnapshot(filename: string, manifest: LegacyExportManifest, source: readonly TableEvidence[]): Promise<void> {
  if (JSON.stringify(await inspectSnapshot(filename, true)) !== JSON.stringify(source)) {
    throw new MigrationError('data_migration_table_mismatch', manifest.migrationId);
  }
  const target = await inspectSnapshot(filename);
  const unchanged = source.filter(table => !['schema_migrations', 'migration_checksums'].includes(table.name));
  for (const table of unchanged) {
    if (JSON.stringify(target.find(candidate => candidate.name === table.name)) !== JSON.stringify(table)) {
      throw new MigrationError('data_migration_table_mismatch', manifest.migrationId);
    }
  }
  if (target.length !== source.length + 1) throw new MigrationError('data_migration_table_mismatch', manifest.migrationId);
  const database = await sqlite3.open(filename, {mode: sqlite3.OPEN_READONLY});
  database.configure('integerMode', 'mixed');
  try {
    const state = await database.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1');
    if (state?.epoch !== manifest.epoch || String(state.materialized_position) !== manifest.accepted || state.bootstrap_state !== 'ready') {
      throw new MigrationError('data_migration_prefix_mismatch', manifest.migrationId);
    }
    const beforeVersions = source.find(table => table.name === 'schema_migrations');
    const beforeChecksums = source.find(table => table.name === 'migration_checksums');
    for (const [name, before] of [['schema_migrations', beforeVersions], ['migration_checksums', beforeChecksums]] as const) {
      const count = await database.get('select count(*) as count from ' + quote(name));
      if (!before || BigInt(String(count?.count)) !== BigInt(before.rows) + 1n) {
        throw new MigrationError('data_migration_table_mismatch', manifest.migrationId);
      }
    }
  } finally {await database.close();}
}

async function verifyEnvironmentRow(database: Connection, manifest: LegacyExportManifest, generation: string,
  state: 'retired' | 'active'): Promise<void> {
  const row = await database.get('select * from data_runtime_environments where singleton=1');
  const checksum = await database.get('select sha256 from migration_checksums where version=233');
  if (row?.format_version !== 1 || row.minimum_writer_generation !== 1 || row.migration_id !== manifest.migrationId
    || row.epoch !== manifest.epoch || row.source_schema_version !== manifest.sourceSchemaVersion
    || String(row.accepted_position) !== manifest.accepted || row.snapshot_sha256 !== manifest.snapshot.sha256
    || row.generation_directory !== generation || row.state !== state || checksum?.sha256 !== environmentMigrationSha256) {
    throw new MigrationError('data_migration_environment_mismatch', manifest.migrationId);
  }
}

function quote(identifier: string): string {return '"' + identifier.replaceAll('"', '""') + '"';}

function typedValue(type: unknown, value: unknown): readonly unknown[] {
  if (type === 'null' && value === null) return ['null'];
  if (type === 'integer' && typeof value === 'bigint') return ['integer', value.toString()];
  if (type === 'real' && typeof value === 'number') {
    const bytes = Buffer.alloc(8); bytes.writeDoubleBE(value);
    return ['real', bytes.toString('hex')];
  }
  if (type === 'text' && typeof value === 'string') return ['text', value];
  if (type === 'blob' && Buffer.isBuffer(value)) return ['blob', value.toString('hex')];
  throw new MigrationError('data_migration_value_type_invalid');
}
