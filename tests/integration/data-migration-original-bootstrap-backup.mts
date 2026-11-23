// Direct port: storage_bootstrap_backup_tests.rs; only the planned physical engine boundary changes.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {lockExistingPair} from '../../services/core/src/data-interface/bootstrap.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {backupBeforeVersion} from '../../services/core/src/storage/backup.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {value} from './data-migration-original-fixture.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
async function sql(epoch:string,state:string,position:bigint){const file=await upgradeFilename('fixture.sqlite3'),connection=await sqlite3.open(file),runtime=await openNoteProjectionRuntime();try{await migrate(connection,runtime);await connection.run('insert into data_runtime_state values(1,1,?1,?2,?3)',epoch,position,state);return {file,connection,logPath:path.join(path.dirname(file),'data-log.sqlite'),runtime};}catch(cause){runtime.close();await connection.close();throw cause;}}
const replaceExtension=(file:string,extension:string)=>file.slice(0,-path.extname(file).length)+extension;
test('preparing_zero_backups_with_missing_initialized_or_partial_logs_restore_normally',async()=>{
 for(const mode of ['missing','initialized','lock-created']){const epoch=randomUUID(),{file,connection:source,logPath,runtime}=await sql(epoch,'preparing',0n);if(mode==='initialized'){const initial=await SqliteLog.open(logPath,{epoch,initialize:'fresh'});await initial.close();}else if(mode==='lock-created'){
 // SQLite creates its ordinary empty file before schema metadata, corresponding to the old empty LOCK-created phase.
 await writeFile(logPath,Buffer.alloc(0));}
 const log=await lockExistingPair(source,logPath);assert.ok(log);assert.equal((await log.head()).epoch,epoch);assert.equal((await log.head()).position,0n);assert.equal(await value(source,'select bootstrap_state from data_runtime_state'),'preparing');const backup=await backupBeforeVersion(source,path.join(path.dirname(file),'backups'),log,MIGRATIONS.at(-1)!.version+1);assert.ok(backup);const backupSql=await sqlite3.open(backup);assert.equal(await value(backupSql,'select bootstrap_state from data_runtime_state'),'preparing');await backupSql.close();await assert.rejects(lockExistingPair(source,logPath));const restoredSql=await sqlite3.open(backup),restored=await Database.open(restoredSql,replaceExtension(backup,'.journal.sqlite'));await restored.withGuard(async guard=>{assert.equal(await value(guard.raw,'select bootstrap_state from data_runtime_state'),'ready');assert.equal(await value(guard.raw,'select epoch from data_runtime_state'),epoch);});await restored.shutdown();await restored.owner!.close(false);await restoredSql.close();const sourceOwner=await Database.open(source,logPath,log);await sourceOwner.withGuard(async guard=>assert.equal(await value(guard.raw,'select bootstrap_state from data_runtime_state'),'ready'));await sourceOwner.shutdown();await sourceOwner.owner!.close(false);await source.close();runtime.close();}
});
test('ready_zero_without_log_and_invalid_preparing_qualifications_never_create_replacements',async()=>{for(const [state,position,epoch] of [['ready',0n,randomUUID()],['preparing',1n,randomUUID()],['preparing',0n,'00000000-0000-0000-0000-000000000000']] as const){const {connection,logPath,runtime}=await sql(epoch,state,position);await assert.rejects(lockExistingPair(connection,logPath));await assert.rejects(stat(logPath),error=>error instanceof Error && 'code' in error && error.code==='ENOENT');await connection.close();runtime.close();}});
test('preparing_with_business_records_is_rejected_by_both_startup_and_backup',async()=>{const epoch=randomUUID(),{file,connection:source,logPath,runtime}=await sql(epoch,'preparing',0n);let log=await SqliteLog.open(logPath,{epoch,initialize:'fresh'});await log.append(1n,Buffer.from('must-not-replay-or-replace'),false);await assert.rejects(backupBeforeVersion(source,path.join(path.dirname(file),'backups'),log,MIGRATIONS.at(-1)!.version+1));await log.close();await assert.rejects(lockExistingPair(source,logPath));log=await SqliteLog.open(logPath,{epoch});assert.deepEqual((await log.readRange(1n,1,100))[0]!.payload,Buffer.from('must-not-replay-or-replace'));await log.close();await source.close();runtime.close();});
