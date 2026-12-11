import {registerProjectionFunctions, type ProjectionRuntime} from '../notes/projection-functions.mts';
import {reconcileNoteCatalogOrderState} from '../notes/catalog/order-keys.mts';
import {projectionRuntimeFor} from '../notes/catalog/text-projection.mts';
import {register as registerIdentity} from '../data-interface/operation-identity.mts';
import {register as registerValues} from '../data-interface/value-functions.mts';
import type {Connection} from './connection.mts';
import {StorageError} from './error.mts';
import {backfillMigrationChecksums, recordMigrationChecksum, tableExists, validateAiCandidateSchema, verifyRecordedMigrationChecksum} from './integrity.mts';
import {BASELINE_VERSION, MIGRATIONS, MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED, PRE_RESET_080_VERSION} from './migrations.mts';
import {RECOVERY_SQL} from './migration-recovery-sql.mts';
import {registerFunctions} from './schema-compat.mts';

export type StartupRecoveryHook = (connection: Connection) => Promise<void>;
export interface RecoverySources {
  readonly projectionRuntime?: ProjectionRuntime;
  readonly startupRecoveryHook?: StartupRecoveryHook;
}
function sql(index: number): string {
  const value = RECOVERY_SQL[index];
  if (value === undefined) throw new StorageError('MigrationIntegrity', 'STORAGE_RECOVERY_SQL_MISSING');
  return value;
}

/** Original migration and recovery sequence, including capability-absent preservation. */
export async function migrateWithRecoverySources(connection: Connection, sources: RecoverySources): Promise<void> {
  await registerProjectionFunctions(connection, sources.projectionRuntime); registerFunctions(connection); registerIdentity(connection); await registerValues(connection);
  await connection.exec(sql(0));
  await reanchorLegacy080IfNeeded(connection);
  for (const migration of MIGRATIONS) await applyMigration(connection, migration.version, migration.sql);
  await reconcileNoteCatalogOrderState(connection);
  await backfillMigrationChecksums(connection); await validateAiCandidateSchema(connection);
  if (sources.startupRecoveryHook) await sources.startupRecoveryHook(connection);
  await connection.run(sql(1)); await connection.run(sql(2));
  await connection.exec(sql(3));
  await connection.run(sql(4)); await connection.exec(sql(5));
}
export async function migrateWithCatalogFunctions(connection: Connection,
  startupRecoveryHook?: StartupRecoveryHook, projectionRuntime?: ProjectionRuntime): Promise<void> {
  await migrateWithRecoverySources(connection, {
    ...(projectionRuntime === undefined ? {} : {projectionRuntime}),
    ...(startupRecoveryHook === undefined ? {} : {startupRecoveryHook}),
  });
}
async function reanchorLegacy080IfNeeded(connection: Connection): Promise<void> {
  const baseline = MIGRATIONS[0];
  if (baseline === undefined) return;
  const hasBaseline = await connection.get('select exists(select 1 from schema_migrations where version = ?1) as present', BASELINE_VERSION);
  if (hasBaseline?.present === 1 || hasBaseline?.present === 1n) return;
  const state = await connection.get('select count(*) as total, max(version) as latest from schema_migrations');
  const total = Number(state?.total ?? 0);
  if (total === 0) return;
  const latest = state?.latest === null || state?.latest === undefined ? null : Number(state.latest);
  if (latest !== PRE_RESET_080_VERSION) {
    throw new StorageError('MigrationIntegrity',
      `当前版本仅支持 0.8.0 及以上或全新空白库，检测到不兼容的旧库版本（${latest ?? 'unknown'}）`);
  }
  const hasChecksums = await tableExists(connection, 'migration_checksums');
  await connection.transaction(async transaction => {
    if (hasChecksums) await transaction.run('delete from migration_checksums');
    await transaction.run('delete from schema_migrations');
    await transaction.run("insert into schema_migrations (version, applied_at) values (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", BASELINE_VERSION);
    if (hasChecksums) await recordMigrationChecksum(transaction, BASELINE_VERSION, baseline.sql);
  });
}

export async function applyMigration(connection: Connection, version: number, statements: string): Promise<void> {
  const row = await connection.get('select exists(select 1 from schema_migrations where version = ?1) as present', version);
  if (row?.present === 1 || row?.present === 1n) {await verifyRecordedMigrationChecksum(connection, version, statements); return;}
  try {await projectionRuntimeFor(connection).ensureReady?.();} catch (cause) {
    if (!(cause instanceof Error && cause.message === 'note_catalog_projection_runtime_missing')) throw cause;
  }
  const foreignKeysDisabled = MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(version);
  if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = off;');
  try {
    await connection.transaction(async transaction => {
      await transaction.exec(statements);
      if (foreignKeysDisabled) {
        const violations = await transaction.all('pragma foreign_key_check');
        if (violations.length) throw new StorageError('MigrationIntegrity', '迁移 ' + version + ' 后发现 ' + violations.length + ' 个外键错误');
      }
      await transaction.run("insert into schema_migrations (version, applied_at) values (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", version);
      await recordMigrationChecksum(transaction, version, statements);
    });
  } finally {if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = on;');}
}
