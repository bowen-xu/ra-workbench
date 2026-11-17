// Original refs: src/log/tests/preparing.rs. Uses real SQLite headers and preserves foreign bytes.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp,access} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-preparing/',import.meta.url));await mkdir(root,{recursive:true});
async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'log.sqlite');}
test('only_preparing_may_initialize_metadata_after_the_empty_engine_was_created',async()=>{
 const file=await filename();const db=await sqlite3.open(file);await db.exec('pragma page_size=1024;vacuum;');await db.close();const epoch=randomUUID();
 await assert.rejects(SqliteLog.open(file,{epoch}));const log=await SqliteLog.open(file,{epoch,initialize:'preparing'});assert.equal((await log.head()).epoch,epoch);assert.equal((await log.head()).position,0n);await log.close();
 const reopened=await SqliteLog.open(file,{epoch});assert.equal((await reopened.head()).epoch,epoch);await reopened.close();
});
test('preparing_refuses_nonempty_engine_without_metadata_and_preserves_its_data',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await db.exec("create table foreign_content(key text,value text);insert into foreign_content values('foreign-key','foreign-data');");await db.close();
 await assert.rejects(SqliteLog.open(file,{epoch:randomUUID(),initialize:'preparing'}));db=await sqlite3.open(file);assert.equal((await db.get("select value from foreign_content where key='foreign-key'"))?.value,'foreign-data');assert.equal(await db.get("select name from sqlite_master where name='log_state'"),undefined);await db.close();
});
test('preparing_refuses_an_already_accepted_business_prefix_and_a_nil_epoch',async()=>{
 const file=await filename();const epoch=randomUUID();const log=await SqliteLog.open(file,{epoch,initialize:'fresh'});await log.append(1n,Buffer.from('accepted-record'),false);await log.close();await assert.rejects(SqliteLog.open(file,{epoch,initialize:'preparing'}));
 const reopened=await SqliteLog.open(file,{epoch});assert.deepEqual((await reopened.readRange(1n,1,100))[0].payload,Buffer.from('accepted-record'));await reopened.close();const missing=path.join(path.dirname(file),'never-created.sqlite');await assert.rejects(SqliteLog.open(missing,{epoch:'00000000-0000-0000-0000-000000000000',initialize:'preparing'}));await assert.rejects(access(missing));
});
