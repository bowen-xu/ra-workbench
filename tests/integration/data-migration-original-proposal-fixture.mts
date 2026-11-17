// Original agent_proposal_applications fixture/target and versioned migration loop.
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {LEGACY_MIGRATIONS,MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from '../../services/core/src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {changeSetFixture,addFile} from './data-migration-original-change-set-fixture.mts';
export async function migrateChangeSetThrough(db:Connection,maximum:number){for(const migration of LEGACY_MIGRATIONS){if(migration.version<=80||migration.version>maximum)continue;const rebuild=MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(migration.version);if(rebuild)await db.exec('pragma foreign_keys=off');await db.transaction(async tx=>{await tx.exec(migration.sql);await tx.run("insert into schema_migrations(version,applied_at) values(?1,'now')",migration.version);});if(rebuild)await db.exec('pragma foreign_keys=on');}await backfillMigrationChecksums(db);}
export async function proposalFixture(){const db=await changeSetFixture();await addFile(db,'main.tex');await addFile(db,'other.tex');await migrate(db);await db.run("insert into agent_proposal_applications(id,change_set_id,direction) values('op','set','apply')");return db;}
export function target(db:Connection){return db.run("insert into agent_proposal_application_files(application_id,change_set_id,relative_path,target_kind) values('op','set','main.tex','disk')");}
