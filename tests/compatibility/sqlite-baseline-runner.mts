import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {registerBaselineFunctions} from './sqlite-baseline-functions.mts';
import type {BaselineAdapters} from './sqlite-baseline-functions.mts';
import {backfillRollbackVisibility} from './sqlite-baseline-backfill.mts';
import type {LegacyAgentReference} from './sqlite-baseline-reference.mts';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;
interface Migration {version: number; file: string | null; inlineSql: string | null; sha256: string; foreignKeysDisabled: boolean;}
interface Manifest {formatVersion: number; repository: string; revision: string; migrations: Migration[];}
const fixture = new URL('../fixtures/migration-baseline/', import.meta.url);

/** Exact deployed checksum exceptions copied from the archived integrity owner. */
const historicChecksums: Readonly<Record<number, readonly [string, string]>> = {
  63: ['279d69137ddccd449e801429f99462cbff2da17c812c44b972016564d0219d05', '003aa681fdf1c0e44d4bd93b201c5a908c378a69dc8677355d4f05c2208e4551'],
  114: ['42f00e2d7ebec85129f493ad665cff5e13a6b22cdb4fcfff10fcc97bf9e985f5', 'db9b6eea85eea41d6e8658d2bf058980f0827b678815cde191bfe089b366c435'],
  118: ['e9b9421430411680fdc518034a3cf00c63246bcd7621ec9716cf93520a1932b7', '6be120040299e7033fc2a6568e7b6e7cfe23d37fbaf173f8f5fcccc2be139278'],
  136: ['f720122dafd68e14302352941e8987bea4922bf0c4798fbf99a913e12b7be463', 'bd3be6e33b9eac03736470114ebf563a55dc8cc698bb64c0c7be038ff4717467'],
  143: ['4c772a1ce2bccc8ac95feebf4e0437b4518cedf4dc4f53cec03c5738ec8d7482', '0ae1becddfb7faa5f226352dc3004de5ebb68692a29b81ca3082912dece2e087'],
  147: ['a0b376c0cd3b74b92b35e20563515b151e1376b909fb66f16859c066881ccd0d', 'bd009123cb810d7d3bba6365186da07df4652aed80a3a7a29dc7c31a2aeb7077'],
  184: ['7248840b62df4b0e4d6e4ace7eb96f7278f32289d2a4ef0a478548d5ad85fc54', 'bb2948706fedca09d9229d43d74772c3911ac3ac7f1ef4cde8c7b24d23573cef'],
};

export async function applyOriginalMigrations(database: Connection, options: {
  through?: number;
  adapters?: BaselineAdapters;
  rollbackProjection?: LegacyAgentReference;
  afterStatements?: (version: number, transaction: Connection) => Promise<void>;
} = {}): Promise<{revision: string; applied: number[]; verified: number[]; functions: ReturnType<typeof registerBaselineFunctions>}> {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', fixture), 'utf8')) as Manifest;
  if (manifest.formatVersion !== 1 || manifest.repository !== 'ra-workbench') throw new Error('MIGRATION_FIXTURE_INVALID');
  const functions = registerBaselineFunctions(database, options.adapters);
  database.configure('integerMode', 'mixed');
  await database.exec(`pragma foreign_keys=on; pragma journal_mode=wal; pragma trusted_schema=off;
    create table if not exists schema_migrations(version integer primary key,applied_at text not null);`);
  const latest = Math.max(...manifest.migrations.map(migration => migration.version));
  const recordedLatest = Number((await database.get('select coalesce(max(version),0) as version from schema_migrations'))?.version);
  if (recordedLatest > latest) throw new Error('MIGRATION_FUTURE_SCHEMA');
  const knownVersions = new Set(manifest.migrations.map(migration => migration.version));
  for (const recorded of await database.all('select version from schema_migrations order by version')) {
    if (!knownVersions.has(Number(recorded.version))) throw new Error('MIGRATION_UNKNOWN_SCHEMA ' + String(recorded.version));
  }
  const applied: number[] = [];
  const verified: number[] = [];
  for (const migration of manifest.migrations) {
    if (migration.version > (options.through ?? latest)) continue;
    const sql = migration.inlineSql ?? await readFile(new URL(migration.file ?? '', fixture), 'utf8');
    const current = createHash('sha256').update(sql).digest('hex');
    if (current !== migration.sha256) throw new Error(`MIGRATION_FIXTURE_HASH ${migration.version}`);
    const exists = await database.get('select version from schema_migrations where version=?', migration.version);
    if (exists) {
      if (await tableExists(database, 'migration_checksums')) {
        const recorded = await database.get('select sha256 from migration_checksums where version=?', migration.version);
        if (recorded && recorded.sha256 !== current
          && !await acceptedChecksum(database, migration.version, String(recorded.sha256), current)) {
          throw new Error(`MIGRATION_CHECKSUM_MISMATCH ${migration.version}`);
        }
      }
      verified.push(migration.version);
      continue;
    }
    if (migration.foreignKeysDisabled) await database.exec('pragma foreign_keys=off');
    try {
      await database.transaction(async transaction => {
        await transaction.exec(sql);
        if (migration.version === 212) {
          if (options.rollbackProjection) await backfillRollbackVisibility(transaction, options.rollbackProjection);
          else {
            const rollback = await transaction.get("select count(*) as count from agent_journal_records where json_extract(payload_json,'$.payload.type')='conversationRolledBack'");
            if (rollback?.count !== 0) throw new Error('MIGRATION_212_BACKFILL_UNAVAILABLE');
          }
        }
        await options.afterStatements?.(migration.version, transaction);
        if (migration.foreignKeysDisabled && (await transaction.all('pragma foreign_key_check')).length !== 0) {
          throw new Error(`MIGRATION_FOREIGN_KEY_VIOLATION ${migration.version}`);
        }
        await transaction.run("insert into schema_migrations values (?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))", migration.version);
        if (await tableExists(transaction, 'migration_checksums')) {
          await transaction.run("insert into migration_checksums values (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(version) do nothing",
            migration.version, current);
        }
      });
      applied.push(migration.version);
    } catch (cause) {
      throw new Error(`MIGRATION_APPLY_FAILED ${migration.version} ${migration.file ?? 'inline'}`, {cause});
    } finally {
      if (migration.foreignKeysDisabled) await database.exec('pragma foreign_keys=on');
    }
  }
  if (await tableExists(database, 'migration_checksums')) {
    for (const migration of manifest.migrations) {
      await database.run(`insert into migration_checksums(version,sha256,recorded_at)
        select ?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') where exists(select 1 from schema_migrations where version=?)
        on conflict(version) do nothing`, migration.version, migration.sha256, migration.version);
    }
  }
  return {revision: manifest.revision, applied, verified, functions};
}

async function acceptedChecksum(database: Connection, version: number, recorded: string, current: string): Promise<boolean> {
  const known = historicChecksums[version];
  if (known && recorded === known[0] && current === known[1]) return true;
  return version === 110 && recorded === '23ab9589f76abe3f71a633c498a24f045dc1ffd6ebb687ffd5111af12d49790e'
    && await tableExists(database, 'agent_force_delete_markers');
}

async function tableExists(database: Connection, table: string): Promise<boolean> {
  return (await database.get("select name from sqlite_master where type='table' and name=?", table)) !== undefined;
}

export const originalMigrationDirectory = fileURLToPath(fixture);
