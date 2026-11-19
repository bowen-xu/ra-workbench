// Direct port: queue_edit/tests/upgrade.rs; real deployed SQL 210, paired accepted suffix and startup drain.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {lockExistingPair} from '../../services/core/src/data-interface/bootstrap.mts';
import {QueueEditIntent} from '../../services/core/src/data-interface/sql-immediate/queue-edit/types.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {prepare} from '../../services/core/src/storage/startup.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {QueueFixture} from './data-migration-original-queue-edit-fixture.mts';
import {acceptPending} from './data-migration-original-queue-ordering-fixture.mts';
import {upgradeFilename,migrationHashes} from './data-migration-original-upgrade-fixture.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
test('paired_210_upgrade_keeps_exact_legacy_queue_receipt_and_pending_suffix_without_fabricating_proof',async()=>{
 const file=await upgradeFilename('queue.sqlite3'),logPath=path.join(path.dirname(file),'data-log.sqlite'),sql=await openFixtureConnection(file);await migrateThrough(sql,210);await backfillMigrationChecksums(sql);const c=randomUUID(),r=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic queue edit')",c);const edit={kind:'add' as const,input:{id:randomUUID(),text:'old synthetic queue',userInput:[],origin:null}},saved=await inputQueue.applyChecked(sql,c,r,0n,edit,async()=>{}),originalCommand=(await sql.get('select command_json from agent_input_queue_receipts where request_id=?1',r))!.command_json,checksums=await migrationHashes(sql,210),db=await Database.open(sql,logPath),intent=new QueueEditIntent(c,r,0n,null,{kind:'context'},edit);let f=new QueueFixture(file,sql,db,intent);await acceptPending(f);let observer=await f.observer();assert.equal(await value(observer,'select materialized_position from data_runtime_state'),0);await observer.close();await f.close();const source=await openFixtureConnection(file),locked=await lockExistingPair(source,logPath);assert.ok(locked);const prepared=await prepare(source,logPath,locked);await migrate(prepared.connection);assert.deepEqual(await migrationHashes(prepared.connection,210),checksums);f=new QueueFixture(file,prepared.connection,await Database.open(prepared.connection,logPath,prepared.log),intent);const status=await f.db.inputQueueEditStatus(intent);assert.equal(status.kind,'unconfirmed');assert.equal(status.detail.safeCause,'legacy_queue_edit_receipt_without_sql_proof');const replay=await f.db.editInputQueue(intent);assert.equal(replay.kind,'legacyReplay');assert.equal(replay.queue.equals(saved),true);assert.deepEqual(await f.count(),[1,0]);observer=await f.observer();assert.equal((await observer.get('select command_json from agent_input_queue_receipts where request_id=?1',r))?.command_json,originalCommand);assert.equal(await value(observer,'select materialized_position from data_runtime_state'),1);await observer.close();f=await f.reopen();const reopened=await f.db.editInputQueue(intent);assert.equal(reopened.kind,'legacyReplay');assert.equal(reopened.queue.equals(saved),true);assert.deepEqual(await f.count(),[1,0]);await f.close();
});
