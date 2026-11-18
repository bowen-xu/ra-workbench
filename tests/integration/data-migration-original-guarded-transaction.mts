// Original data_interface/guarded_transaction.rs inline regression.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {run} from '../../services/core/src/data-interface/guarded-transaction.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
test('panic_with_an_open_transaction_blocks_owner_and_reopen_rolls_back',async()=>{
 using runtime=await openNoteProjectionRuntime();
 const filename=await upgradeFilename('data.sqlite'),log=path.join(path.dirname(filename),'data-log.sqlite');const sql=await sqlite3.open(filename);await migrate(sql,runtime);await sql.exec("create table fixture_panic(id integer primary key,value text not null);insert into fixture_panic values(1,'before');");const db=await Database.open(sql,log),guard=await db.lock();
 await assert.rejects(run(guard,async connection=>{await connection.exec("begin deferred;update fixture_panic set value='after' where id=1;");throw new Error('synthetic transaction panic');}));assert.equal(guard.raw.inTransaction,true);await guard.close();await assert.rejects(db.lock(),undefined,'panic must retain the original owner barrier');await db.owner!.close(false);await sql.close();
 const reopenedSql=await sqlite3.open(filename),reopened=await Database.open(reopenedSql,log);await reopened.withGuard(async current=>assert.equal((await current.raw.get('select value from fixture_panic where id=1'))?.value,'before'));await reopened.owner!.close(false);await reopenedSql.close();
});
