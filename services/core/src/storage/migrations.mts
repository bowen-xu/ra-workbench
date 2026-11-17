import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {StorageError} from './error.mts';
export interface Migration {readonly version: number; readonly sql: string; readonly sha256: string; readonly foreignKeysDisabled: boolean;}
interface Definition {version: number; file: string | null; inlineSql: string | null; sha256: string; foreignKeysDisabled: boolean;}
const root = new URL('./migration-definitions/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8')) as {formatVersion: number; revision: string; migrations: Definition[]};
if (manifest.formatVersion !== 1 || manifest.revision !== 'c54f79601cc6bd5fb778b939535a4ef95dd32d70') throw new StorageError('MigrationIntegrity', 'SQL_MIGRATION_MANIFEST_INVALID');
export const LEGACY_MIGRATIONS: readonly Migration[] = await Promise.all(manifest.migrations.map(async definition => {
  const sql = definition.inlineSql ?? await readFile(new URL(definition.file ?? '', root), 'utf8');
  if (createHash('sha256').update(sql).digest('hex') !== definition.sha256) throw new StorageError('MigrationIntegrity', 'SQL_MIGRATION_SOURCE_CHANGED ' + definition.version);
  return {version: definition.version, sql, sha256: definition.sha256, foreignKeysDisabled: definition.foreignKeysDisabled};
}));

const environmentSql = await readFile(new URL('../migration/0233_typescript_data_environment.sql', import.meta.url), 'utf8');
export const MIGRATIONS: readonly Migration[] = [...LEGACY_MIGRATIONS, {version: 233, sql: environmentSql,
  sha256: createHash('sha256').update(environmentSql).digest('hex'), foreignKeysDisabled: false}];
export const MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED = MIGRATIONS.filter(value => value.foreignKeysDisabled).map(value => value.version);
