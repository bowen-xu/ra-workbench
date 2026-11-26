// Original storage_migration_tests.rs::migrate_through, with production SQL and callbacks.
import type {Connection} from '../../src/storage/connection.mts';
import {MIGRATIONS,MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from '../../src/storage/migrations.mts';
import {register} from '../../src/data-interface/operation-identity.mts';
import {registerProjectionFunctions, type ProjectionRuntime} from '../../src/notes/projection-functions.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {projectionRuntimeFor} from '../../src/notes/catalog/text-projection.mts';
import {registerFunctions} from '../../src/storage/schema-compat.mts';
import {backfillIn} from '../../src/agent/repository/search-visibility.mts';
export async function migrateThrough(db: Connection,maximumVersion: number,runtime?: ProjectionRuntime): Promise<void>{
 let owned: Awaited<ReturnType<typeof openNoteProjectionRuntime>> | undefined;
 if (runtime === undefined) {
  try {runtime = projectionRuntimeFor(db);} catch {owned = await openNoteProjectionRuntime(); runtime = owned;}
  if (owned !== undefined) {
   const close = db.close.bind(db); let released = false;
   db.close = async () => {await close(); if (!released && !db.open) {released = true; owned?.close();}};
  }
 }
 register(db);await registerProjectionFunctions(db,runtime);registerFunctions(db);await db.exec('pragma foreign_keys=on;create table schema_migrations(version integer primary key,applied_at text not null);');
 for(const migration of MIGRATIONS){if(migration.version>maximumVersion)break;const rebuild=MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(migration.version);if(rebuild)await db.exec('pragma foreign_keys=off;');
 await db.transaction(async tx=>{await tx.exec(migration.sql);if(migration.version===212)await backfillIn(tx);await tx.run("insert into schema_migrations(version,applied_at) values(?1,'now')",migration.version);});
 if(rebuild)await db.exec('pragma foreign_keys=on;');}
}
/** Names are static test-owned constants, never public SQL input. */
export async function count(db: Connection,table: string): Promise<number>{return Number((await db.get(`select count(*) as count from ${table}`))?.count);}
export async function value(db: Connection,sql: string): Promise<unknown>{return Object.values((await db.get(sql))??{})[0];}
