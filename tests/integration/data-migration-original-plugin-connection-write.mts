// Direct port: plugin_resources/connection_write_tests.rs. The installed driver's public
// declarative authorizer denies TRANSACTION instead of an unsupported JS authorizer counter.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {writeOnConnection} from '../../services/core/src/data-interface/plugin-resources.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {PackageFixture,call,text,cell,rejected} from './data-migration-original-plugin-resource-fixture.mts';
const UPDATE_SQL='update records set value=?1 where id=?2';
async function resource(sql=UPDATE_SQL,access:'read'|'write'='write',columns:ReturnType<typeof text>[]=[]){return (await PackageFixture.create([['write.sql',sql]])).resource('write.sql',access,[text(),text()],columns);}
async function database(){const db=await sqlite3.open(':memory:');await db.exec("create table records(id text primary key,value text);create table observed(value text);insert into records values('candidate','pending');");return db;}
function forbidTransactions(db:Connection){db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION}]});}
async function values(db:Connection){const row=await db.get("select (select value from records where id='candidate') as value,(select count(*) from observed) as count");return [row?.value,row?.count];}
test('connection_write_keeps_autocommit_and_original_ignore_fail_trigger_effects',async()=>{
 const write=await resource();for(const [raise,retained] of [['ignore',true],["fail,'private trigger body'",true],["abort,'private trigger body'",false]] as const){const original=await database();const adapted=await database();const trigger=`create trigger observation before update on records begin insert into observed values('private observation');select raise(${raise});end;`;await original.exec(trigger);await adapted.exec(trigger);forbidTransactions(adapted);
 const expected=await original.run(UPDATE_SQL,'dismiss','candidate').then(result=>({kind:'ok' as const,result}),error=>({kind:'error' as const,error}));const actual=await writeOnConnection(adapted,write,call(write,['dismiss','candidate'])).then(result=>({kind:'ok' as const,result}),error=>({kind:'error' as const,error}));assert.equal(actual.kind,expected.kind);
 if(expected.kind==='ok'&&actual.kind==='ok')assert.equal(actual.result,BigInt(expected.result.changes));else if(expected.kind==='error'&&actual.kind==='error'){assert.equal(actual.error.code,'plugin_data_sql_failed');assert.equal(actual.error.phase,'execute');assert.equal(actual.error.sqliteExtendedCode,expected.error.errno);assert.equal(actual.error.safeCause,'ConstraintViolation');for(const privateValue of [UPDATE_SQL,'private trigger body','private observation','dismiss','candidate'])assert.equal(JSON.stringify(actual.error).includes(privateValue),false);}else assert.fail('adapter must retain original statement outcome');
 assert.deepEqual(await values(adapted),await values(original));assert.deepEqual(await values(adapted),['pending',Number(retained)]);assert.equal(adapted.inTransaction,false);adapted.authorizer(null);await original.close();await adapted.close();}
});
test('connection_write_returns_actual_zero_and_does_not_finish_an_existing_transaction',async()=>{
 const write=await resource();const db=await database();assert.equal(await writeOnConnection(db,write,call(write,['dismiss','absent'])),0n);await db.exec('begin deferred;');forbidTransactions(db);assert.equal(await writeOnConnection(db,write,call(write,['dismiss','candidate'])),1n);assert.equal((await values(db))[0],'dismiss');assert.equal(db.inTransaction,true);db.authorizer(null);await db.exec('rollback;');assert.equal((await values(db))[0],'pending');await db.close();
});
test('connection_write_keeps_fixed_access_call_and_statement_checks_before_writes',async()=>{
 const db=await database();forbidTransactions(db);const read=await resource('select ?1,?2','read',[text(),text()]);assert.equal((await rejected(writeOnConnection(db,read,call(read,['dismiss','candidate'])))).safeCause,'resource_access_mismatch');const write=await resource();const valid=call(write,['dismiss','candidate']);
 for(const invalid of [{...valid,id:'literature.other'},{...valid,version:2},{...valid,arguments:[]},{...valid,arguments:[cell(null),cell('candidate')]}])assert.equal((await rejected(writeOnConnection(db,write,invalid))).code,'plugin_data_call_invalid');for(const sql of ['select ?1,?2','update records set value=?1 where id=?2 returning value']){const incompatible=await resource(sql);assert.equal((await rejected(writeOnConnection(db,incompatible,call(incompatible,['dismiss','candidate'])))).code,'plugin_data_statement_incompatible');}assert.deepEqual(await values(db),['pending',0]);assert.equal(db.inTransaction,false);db.authorizer(null);await db.close();
});
