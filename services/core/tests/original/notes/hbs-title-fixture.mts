// Original storage_migration_tests.rs migrate_through, scoped to title upgrade tests.
import type {Connection} from '../../../src/storage/connection.mts';
import {register as registerIdentity} from '../../../src/data-interface/operation-identity.mts';
import {registerProjectionFunctions} from '../../../src/notes/projection-functions.mts';
import {registerFunctions} from '../../../src/storage/schema-compat.mts';
import {backfillIn} from '../../../src/agent/repository/search-visibility.mts';
import {LEGACY_MIGRATIONS, MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from '../../../src/storage/migrations.mts';
export async function migrateThrough(connection: Connection, maximumVersion: number): Promise<void> {
  registerIdentity(connection); await registerProjectionFunctions(connection); registerFunctions(connection);
  await connection.exec(`pragma foreign_keys = on;
             create table schema_migrations (
                 version integer primary key,
                 applied_at text not null
             );`);
  for (const {version, sql} of LEGACY_MIGRATIONS) {
    if (version > maximumVersion) break;
    const foreignKeysDisabled = MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(version);
    if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = off;');
    await connection.exec('BEGIN DEFERRED');
    try {
      await connection.exec(sql); if (version === 212) await backfillIn(connection);
      await connection.run("insert into schema_migrations (version, applied_at) values (?1, 'now')", [BigInt(version)]);
      await connection.exec('COMMIT');
    } catch (cause) {if (connection.inTransaction) await connection.exec('ROLLBACK'); throw cause;}
    if (foreignKeysDisabled) await connection.exec('pragma foreign_keys = on;');
  }
}
