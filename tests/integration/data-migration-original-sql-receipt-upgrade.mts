// Original storage_migration_tests/sql_immediate_receipts.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {journalOperationId} from '../../services/core/src/data-interface/operation-identity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename,migrationHashes} from './data-migration-original-upgrade-fixture.mts';
const receipt=(db:Connection,operation:string,fence:number)=>db.run("insert into data_sql_operation_receipts values(?1,?2,'identity.fixture',1,?3,?4,'null')",operation,randomUUID(),Buffer.alloc(32,5),fence);
const batch=(db:Connection,c:string,b:string)=>db.run("insert into agent_journal_batches values(?1,?2,0,1,'retained-legacy-hash')",c,b);
const conversation=(db:Connection,id:string)=>db.run("insert into agent_conversations(id,title) values(?1,'legacy identity')",id);
const schema=(db:Connection)=>db.all('select type,name,sql from sqlite_schema order by type,name');
test('real_210_upgrade_backfills_all_legacy_operations_and_preserves_frozen_hashes',async()=>{
 const file=await upgradeFilename();let db=await sqlite3.open(file);await migrateThrough(db,210);await backfillMigrationChecksums(db);const b=randomUUID();for(const c of [randomUUID(),randomUUID()]){await conversation(db,c);await batch(db,c,b);}const before=await migrationHashes(db,210);assert.equal(await value(db,'select count(*) from data_operation_receipts'),0);await migrate(db);assert.equal(await value(db,'select max(version) from schema_migrations'),MIGRATIONS.at(-1)!.version);
 const indexed=await db.all('select conversation_id,batch_id,operation_id from data_journal_operation_ids order by conversation_id');assert.equal(indexed.length,2);for(const row of indexed){assert.equal(row.batch_id,b);assert.equal(row.operation_id,journalOperationId(String(row.conversation_id),b));await assert.rejects(receipt(db,String(row.operation_id),0));}
 assert.deepEqual(await migrationHashes(db,210),before);assert.equal(await value(db,"select count(*) from agent_journal_batches where payload_hash='retained-legacy-hash'"),2);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();db=await sqlite3.open(file);await migrate(db);assert.equal(await value(db,'select max(version) from schema_migrations'),MIGRATIONS.at(-1)!.version);assert.equal(await value(db,'select count(*) from data_journal_operation_ids'),2);await db.close();
});
test('invalid_old_uuid_rolls_back_the_real_211_and_reopen_keeps_legacy_evidence',async()=>{
 for(const [c,b] of [['invalid-old-conversation',randomUUID()],[randomUUID(),'invalid-old-batch'],['00000000-0000-0000-0000-000000000000',randomUUID()]]){const file=await upgradeFilename('invalid.sqlite3');let db=await sqlite3.open(file);await migrateThrough(db,210);await backfillMigrationChecksums(db);await conversation(db,c!);await batch(db,c!,b!);const before=await schema(db);
 for(let i=0;i<2;i++){await assert.rejects(migrate(db),error=>String(error).includes('DATA_JOURNAL_IDENTITY_INVALID')&&!String(error).includes('invalid-old-conversation')&&!String(error).includes('invalid-old-batch'));assert.equal(await value(db,'select max(version) from schema_migrations'),210);assert.deepEqual(await schema(db),before);assert.equal(await value(db,'pragma foreign_keys'),1);assert.equal(await value(db,'select count(*) from migration_checksums where version=211'),0);assert.equal(await value(db,'select payload_hash from agent_journal_batches'),'retained-legacy-hash');await db.close();db=await sqlite3.open(file);}await db.close();}
});
test('sql_receipts_use_zero_or_shared_fences_and_both_namespace_guards_are_atomic',async()=>{
 const db=await sqlite3.open(':memory:');await migrate(db);await receipt(db,randomUUID(),0);await receipt(db,randomUUID(),0);await assert.rejects(receipt(db,randomUUID(),-1));const c=randomUUID(),b=randomUUID(),operation=journalOperationId(c,b);await conversation(db,c);await receipt(db,operation,0);await assert.rejects(batch(db,c,b));assert.equal(await value(db,'select count(*) from agent_journal_batches'),0);assert.equal(await value(db,'select count(*) from data_journal_operation_ids'),0);
 const epoch=randomUUID();await assert.rejects(db.run("insert into data_operation_receipts values(?1,?2,1,?3,'1')",operation,epoch,Buffer.alloc(32,8)));const logOperation=randomUUID();await db.run("insert into data_operation_receipts values(?1,?2,1,?3,'1')",logOperation,epoch,Buffer.alloc(32,8));await assert.rejects(receipt(db,logOperation,0));
 await db.exec('begin;');await batch(db,c,randomUUID());assert.equal(await value(db,'select count(*) from data_journal_operation_ids'),1);await db.exec('rollback;');assert.equal(await value(db,'select count(*) from data_journal_operation_ids'),0);await assert.rejects(db.run("insert into data_sql_operation_receipts values(?1,?2,'identity.fixture',1,x'00',0,'null')",randomUUID(),epoch));await db.close();
});
