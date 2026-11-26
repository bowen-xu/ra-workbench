import {registerProjectionFunctions, type ProjectionRuntime} from '../notes/projection-functions.mts';
import {backfillIn} from '../agent/repository/search-visibility.mts';
import {register as registerIdentity} from '../data-interface/operation-identity.mts';
import {register as registerValues} from '../data-interface/value-functions.mts';
import type {Connection} from './connection.mts';
import {StorageError} from './error.mts';
import {backfillMigrationChecksums, recordMigrationChecksum, validateAiCandidateSchema, verifyRecordedMigrationChecksum} from './integrity.mts';
import {MIGRATIONS, MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from './migrations.mts';
import {RECOVERY_SQL} from './migration-recovery-sql.mts';
import {registerFunctions} from './schema-compat.mts';
import type {NoteTraceBinding} from '../runtime-plugins/literature-trace/binding.mts';

export type CandidateRecoverySource = (connection: Connection) => Promise<void>;
export interface PaperAnalysisSource {interrupt(connection: Connection): Promise<void>;}
export type NativeNoteTraceBinding = NoteTraceBinding;
export interface RecoverySources {
  readonly projectionRuntime?: ProjectionRuntime;
  readonly paperAnalysisSource?: PaperAnalysisSource;
  readonly candidateRecoverySource?: CandidateRecoverySource;
  readonly native?: NativeNoteTraceBinding;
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
  for (const migration of MIGRATIONS) await applyMigration(connection, migration.version, migration.sql);
  await backfillMigrationChecksums(connection); await validateAiCandidateSchema(connection);
  const nativeRecovery = sources.native ? await sources.native.service.recoverStartupCandidates(connection, sources.native.packageKey) : undefined;
  if (!nativeRecovery && sources.candidateRecoverySource) await sources.candidateRecoverySource(connection);
  await connection.run(sql(1)); await connection.run(sql(2)); await connection.run(sql(3));
  await connection.exec(sql(sources.candidateRecoverySource || nativeRecovery ? 4 : 5));
  if (nativeRecovery) await nativeRecovery.interrupt(connection);
  else if (sources.paperAnalysisSource) await sources.paperAnalysisSource.interrupt(connection);
  await connection.run(sql(6)); await connection.exec(sql(7));
}
export async function migrateWithCatalogFunctions(connection: Connection, paperAnalysisSource?: PaperAnalysisSource,
  candidateRecoverySource?: CandidateRecoverySource, projectionRuntime?: ProjectionRuntime): Promise<void> {
  await migrateWithRecoverySources(connection, {
    ...(projectionRuntime === undefined ? {} : {projectionRuntime}),
    ...(paperAnalysisSource === undefined ? {} : {paperAnalysisSource}),
    ...(candidateRecoverySource === undefined ? {} : {candidateRecoverySource}),
  });
}
export async function applyMigration(connection: Connection, version: number, statements: string): Promise<void> {
  const row = await connection.get('select exists(select 1 from schema_migrations where version = ?1) as present', version);
  if (row?.present === 1 || row?.present === 1n) {await verifyRecordedMigrationChecksum(connection, version, statements); return;}
  const foreignKeysDisabled = MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(version);
  if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = off;');
  try {
    await connection.transaction(async transaction => {
      await transaction.exec(statements);
      if (version === 212) await backfillIn(transaction);
      if (foreignKeysDisabled) {
        const violations = await transaction.all('pragma foreign_key_check');
        if (violations.length) throw new StorageError('MigrationIntegrity', '迁移 ' + version + ' 后发现 ' + violations.length + ' 个外键错误');
      }
      await transaction.run("insert into schema_migrations (version, applied_at) values (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", version);
      await recordMigrationChecksum(transaction, version, statements);
    });
  } finally {if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = on;');}
}
