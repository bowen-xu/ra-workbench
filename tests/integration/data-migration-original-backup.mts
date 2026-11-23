// Direct port: storage_backup.rs inline tests. Backups use the native SQLite backup implementation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {lockExistingPair} from '../../services/core/src/data-interface/bootstrap.mts';
import {backupBeforeVersion,backupBeforePendingMigrationsLocked} from '../../services/core/src/storage/backup.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {RecoveryFixture} from './data-migration-original-journal-recovery-fixture.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {value} from './data-migration-original-fixture.mts';
const replaceExtension=(file:string,extension:string)=>file.slice(0,-path.extname(file).length)+extension;
test('creates_a_recoverable_backup_before_pending_migrations',async()=>{
 const file=await upgradeFilename('research-assistant.sqlite3'),connection=await sqlite3.open(file);await connection.exec("create table schema_migrations(version integer primary key,applied_at text not null);insert into schema_migrations values(1,'now');create table backup_sentinel(value text not null);insert into backup_sentinel values('preserved');");const backupPath=await backupBeforePendingMigrationsLocked(connection,path.join(path.dirname(file),'backups'));assert.ok(backupPath);const backup=await sqlite3.open(backupPath);assert.equal(await value(backup,'select value from backup_sentinel'),'preserved');if(process.platform!=='win32')assert.equal((await stat(backupPath)).mode&0o777,0o600);await backup.close();await connection.close();
});
test('paired_backup_requires_log_lock_and_restores_unmaterialized_suffix',async()=>{
 const fixture=await RecoveryFixture.create(),id=randomUUID(),logPath=path.join(path.dirname(fixture.file),'data-log.sqlite');await fixture.db.write(JournalCommand.new(id,randomUUID(),0n,[],'paired backup',1790000000000n),{});await fixture.close();const source=await sqlite3.open(fixture.file),futureVersion=MIGRATIONS.at(-1)!.version+1;await assert.rejects(backupBeforeVersion(source,path.join(path.dirname(fixture.file),'unowned'),undefined,futureVersion));const log=await lockExistingPair(source,logPath);assert.ok(log);const backup=await backupBeforeVersion(source,path.join(path.dirname(fixture.file),'arbitrary','backups'),log,futureVersion);assert.ok(backup);const manifest=decodeJsonValue(await readFile(replaceExtension(backup,'.pair.json'))) as Record<string, unknown>;assert.equal(manifest.materializedPosition,0n);assert.equal(manifest.acceptedPosition,1n);const restoredSql=await sqlite3.open(backup),restored=await Database.open(restoredSql,replaceExtension(backup,'.journal.sqlite'));await restored.withGuard(async guard=>assert.equal(await value(guard.raw,'select count(*) from agent_conversations'),1));await assert.rejects(lockExistingPair(source,logPath));await restored.owner!.close(false);await restoredSql.close();await log.close();await source.close();
});
