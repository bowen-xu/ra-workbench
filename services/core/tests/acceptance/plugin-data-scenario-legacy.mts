/** Build only a synthetic, temporary pre-plugin database for a plugin scenario.
 * Plugin-owned fixture data is bound as values in tables the package adopts;
 * neither SQL nor a filesystem path is accepted from the scenario. */
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../src/storage/connection.mts';
import type {ProjectionRuntime} from '../../src/notes/projection-functions.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../src/storage/integrity.mts';
import {migrateThrough} from '../original/storage-migration-fixture.mts';

type Cell = null | string | number;
type Row = Readonly<Record<string, Cell>>;
interface Insert {readonly table: string; readonly values: Row}
interface Update extends Insert {readonly key: {readonly column: string; readonly value: string | number}}
export interface LegacyScenario {readonly version: number; readonly inserts: readonly Insert[]; readonly updates?: readonly Update[]}
export type LegacyHistory = readonly {readonly version: number; readonly sha256: string}[];

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{0,127}$/u.test(value);
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const cell = (value: unknown): value is Cell => value === null || typeof value === 'string' && Buffer.byteLength(value) <= 1024 * 1024
  || typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key));
function row(value: unknown): value is Row {
  return object(value) && Object.keys(value).length > 0 && Object.keys(value).length <= 64
    && Object.entries(value).every(([name, item]) => identifier(name) && cell(item));
}
/** Validate the whole fixture before opening or writing the temporary database. */
export function validateLegacyScenario(value: unknown, adoptedTables: readonly string[]): asserts value is LegacyScenario {
  const validVersion = object(value) && Number.isSafeInteger(value.version) && MIGRATIONS.some(migration => migration.version === value.version)
    && Number(value.version) < MIGRATIONS.at(-1)!.version;
  if (!validVersion || !object(value) || !exact(value, ['version', 'inserts', 'updates']) || !Array.isArray(value.inserts)
    || value.inserts.length > 256 || value.updates !== undefined && (!Array.isArray(value.updates) || value.updates.length > 256))
    throw new Error('Invalid synthetic legacy fixture');
  const validTable = (name: unknown): name is string => identifier(name) && adoptedTables.includes(name);
  for (const insert of value.inserts) {
    if (!object(insert) || !exact(insert, ['table', 'values']) || !validTable(insert.table) || !row(insert.values))
      throw new Error('Invalid synthetic legacy insert');
  }
  for (const update of value.updates ?? []) {
    if (!object(update) || !exact(update, ['table', 'values', 'key']) || !validTable(update.table) || !row(update.values)
      || !object(update.key) || !exact(update.key, ['column', 'value']) || !identifier(update.key.column)
      || !cell(update.key.value) || update.key.value === null || Object.hasOwn(update.values, update.key.column))
      throw new Error('Invalid synthetic legacy update');
  }
}
async function history(db: Connection, version: number): Promise<LegacyHistory> {
  const recorded = await db.all<{version: number | bigint; sha256: string}>(
    'select m.version,c.sha256 from schema_migrations m left join migration_checksums c on c.version=m.version where m.version<=?1 order by m.version', [version]);
  return recorded.map(entry => ({version: Number(entry.version), sha256: entry.sha256}));
}
export async function assertLegacyHistory(db: Connection, expected: LegacyHistory): Promise<void> {
  assert.deepEqual(await history(db, expected.at(-1)!.version), expected, 'the deployed migration history remains unchanged');
}
export async function createLegacyScenario(dataDirectory: string, fixture: LegacyScenario, adoptedTables: readonly string[], runtime: ProjectionRuntime): Promise<LegacyHistory> {
  validateLegacyScenario(fixture, adoptedTables);
  await mkdir(dataDirectory, {recursive: true});
  const db = await sqlite3.open(path.join(dataDirectory, 'research-assistant.sqlite3'));
  try {
    await migrateThrough(db, fixture.version, runtime);
    await backfillMigrationChecksums(db);
    const expected = MIGRATIONS.filter(migration => migration.version <= fixture.version).map(({version, sha256}) => ({version, sha256}));
    assert.deepEqual(await history(db, fixture.version), expected, 'the temporary database has the exact old migration history');
    assert.equal(Number((await db.get('select max(version) as version from schema_migrations'))?.version), fixture.version);
    await db.transaction(async tx => {
      for (const entry of fixture.inserts) {
        const fields = Object.keys(entry.values);
        await tx.run(`insert into "${entry.table}" (${fields.map(name => `"${name}"`).join(',')}) values (${fields.map((_, index) => `?${index + 1}`).join(',')})`, fields.map(name => entry.values[name]));
      }
      for (const entry of fixture.updates ?? []) {
        const fields = Object.keys(entry.values);
        const result = await tx.run(`update "${entry.table}" set ${fields.map((name, index) => `"${name}"=?${index + 1}`).join(',')} where "${entry.key.column}"=?${fields.length + 1}`,
          [...fields.map(name => entry.values[name]), entry.key.value]);
        assert.equal(result.changes, 1, 'the synthetic legacy update must match exactly one row');
      }
      assert.deepEqual(await tx.all('pragma foreign_key_check'), [], 'the synthetic legacy data satisfies its original foreign keys');
    });
    return expected;
  } finally {await db.close();}
}
