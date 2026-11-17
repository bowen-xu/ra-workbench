// Original storage_migration_tests.rs::migrate_through, with production SQL and callbacks.
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {MIGRATIONS,MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from '../../services/core/src/storage/migrations.mts';
import {register} from '../../services/core/src/data-interface/operation-identity.mts';
import {registerProjectionFunctions} from '../../services/core/src/notes/projection-functions.mts';
import {registerFunctions} from '../../services/core/src/storage/schema-compat.mts';
import {backfillIn} from '../../services/core/src/agent/repository/search-visibility.mts';
export async function migrateThrough(db: Connection,maximumVersion: number): Promise<void>{
 register(db);await registerProjectionFunctions(db);registerFunctions(db);await db.exec('pragma foreign_keys=on;create table schema_migrations(version integer primary key,applied_at text not null);');
 for(const migration of MIGRATIONS){if(migration.version>maximumVersion)break;const rebuild=MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(migration.version);if(rebuild)await db.exec('pragma foreign_keys=off;');
 await db.transaction(async tx=>{await tx.exec(migration.sql);if(migration.version===212)await backfillIn(tx);await tx.run("insert into schema_migrations(version,applied_at) values(?1,'now')",migration.version);});
 if(rebuild)await db.exec('pragma foreign_keys=on;');}
}
/** Names are static test-owned constants, never public SQL input. */
export async function count(db: Connection,table: string): Promise<number>{return Number((await db.get(`select count(*) as count from ${table}`))?.count);}
export async function value(db: Connection,sql: string): Promise<unknown>{return Object.values((await db.get(sql))??{})[0];}
