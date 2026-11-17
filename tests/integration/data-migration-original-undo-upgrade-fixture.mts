// Original undo_restoration_upgrade.rs::fixture; deployed 118 bytes are immutable.
import {readFile} from 'node:fs/promises';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {LEGACY_MIGRATIONS,MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED} from '../../services/core/src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {changeSetFixture,addFile} from './data-migration-original-change-set-fixture.mts';
import {CHECKPOINT} from './data-migration-original-proposal-upgrade-fixture.mts';
import {value} from './data-migration-original-fixture.mts';
export const ORIGINAL=LEGACY_MIGRATIONS.find(m=>m.version===118)!.sql;
export const CORRECTED=await readFile(new URL('../fixtures/data-migration-original/0118_corrected.sql',import.meta.url),'utf8');
export const ORIGINAL_HASH='6be120040299e7033fc2a6568e7b6e7cfe23d37fbaf173f8f5fcccc2be139278',CORRECTED_HASH='e9b9421430411680fdc518034a3cf00c63246bcd7621ec9716cf93520a1932b7';
export const guard=(db:Connection)=>value(db,"select sql from sqlite_master where name='agent_editor_restorations_admission'");
export const checksum=(db:Connection)=>value(db,'select sha256 from migration_checksums where version=118');
export async function undoFixture(corrected:boolean,maximum:number){const db=await changeSetFixture();await addFile(db,'main.tex');for(const migration of LEGACY_MIGRATIONS){if(migration.version<=80||migration.version>maximum)continue;const rebuild=MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED.includes(migration.version);if(rebuild)await db.exec('pragma foreign_keys=off');await db.transaction(async tx=>{await tx.exec(migration.version===118&&corrected?CORRECTED:migration.sql);await tx.run("insert into schema_migrations(version,applied_at) values(?1,'now')",migration.version);});if(rebuild)await db.exec('pragma foreign_keys=on');}await backfillMigrationChecksums(db);await db.run('update migration_checksums set sha256=?1 where version=118',corrected?CORRECTED_HASH:ORIGINAL_HASH);await db.exec("insert into agent_proposal_applications(id,change_set_id,direction) values('op','set','apply');insert into agent_proposal_application_files(application_id,change_set_id,relative_path,target_kind) values('op','set','main.tex','disk');");await db.run("insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at) values('m','main.tex',3,?1,'now')",CHECKPOINT);return db;}
