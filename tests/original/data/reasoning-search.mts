/** Complete original reasoning search, opaque-provider and real208 upgrade cases. */
import assert from'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';import path from'node:path';import sqlite3 from'@appthreat/sqlite3';
import{NativeItemData}from'@research-assistant/agent-core/protocol';import{Database}from'../../../services/core/src/data-interface/database.mts';import{backfillMigrationChecksums}from'../../../services/core/src/storage/integrity.mts';
import{rootDir,openLogged,accepted,added,delta,part,summaryKind,write,history,assertEvents,assertFk,search,scalar,migrateThrough}from'./reasoning-fixture.mts';
test('incomplete_interleaved_summary_is_hidden_then_complete_parts_match_independently',async()=>{
 const root=await rootDir();let database=await openLogged(root);const id=randomUUID(),turn=randomUUID(),item=randomUUID();
 const draft=await write(database,id,0n,[{type:'itemStarted',turnId:turn,itemId:item,kind:summaryKind([])},added(turn,item,'0'),delta(turn,item,'0','ab'),added(turn,item,'1'),delta(turn,item,'1','X'),delta(turn,item,'0','cd')],'part search','immediate');
 assert.equal(await database.withGuard(g=>scalar(g.raw,'select body from agent_messages where item_id=?1',[item])),'abXcd');for(const term of['bX','abcd','ab','X'])assert.equal((await search(database,term)).hits.length,0,term);
 const expected=[...draft,...await write(database,id,BigInt(draft.length),[accepted(turn,item,'abcdX',[part('0',0,4),part('1',4,1)])],null,'automatic')];
 for(const[term,excerpt]of[['abcd','abcd'],['X','X']]){const result=await search(database,term);assert.equal(result.hits.length,1);const hit=result.hits[0];assert.equal(hit.item_id,item);assert.equal(hit.turn_id,turn);assert.equal(hit.start_seq,1n);assert.equal(hit.excerpt,excerpt);assert.equal(hit.completed,true);}
 for(const term of['bX','dX'])assert.equal((await search(database,term)).hits.length,0,term);await database.withGuard(async guard=>assertEvents(await history(guard.raw,id),expected));await database.shutdown();
 database=await openLogged(root);assert.equal((await search(database,'X')).hits[0].excerpt,'X');await database.withGuard(guard=>guard.raw.run("update agent_conversations set title='X title' where id=?1",[id]));
 const title=await search(database,'X');assert.equal(title.hits.length,1);assert.equal(title.hits[0].item_id,null);assert.equal(title.hits[0].excerpt,'X title');await database.shutdown();
});
test('multiple_matching_parts_return_one_real_item_and_empty_opaque_rows_stay_unsearchable',async()=>{
 const root=await rootDir(),database=await openLogged(root),id=randomUUID(),turn=randomUUID(),item=randomUUID(),first='first needle',second='last needle';
 await write(database,id,0n,[accepted(turn,item,first+second,[part('-1',0,Buffer.byteLength(first)),part('9223372036854775807',Buffer.byteLength(first),Buffer.byteLength(second))])],'multi part fixture','immediate');
 const later=randomUUID();await write(database,id,1n,[accepted(turn,later,'another needle',[part('9007199254740993',0,Buffer.byteLength('another needle'))])],null,'automatic');
 let result=await search(database,'needle');assert.equal(result.hits.length,1);assert.equal(result.hits[0].item_id,item);assert.equal(result.hits[0].excerpt,first);assert.equal(result.next,null);
 result=await search(database,'last needle');assert.equal(result.hits.length,1);assert.equal(result.hits[0].item_id,item);assert.equal(result.hits[0].excerpt,second);
 result=await search(database,'another');assert.equal(result.hits[0].item_id,later);assert.equal(result.hits[0].start_seq,2n);
 const native=NativeItemData.new('responses',{providerId:'fixture',modelId:'fixture',revision:null},'reasoning',{encrypted_content:'opaque-only-needle'}),wire=native.toWire();wire.item_id='opaque-fixture';const owned=NativeItemData.fromWire(wire),empty=randomUUID();
 await write(database,id,2n,[accepted(turn,empty,'',[]),{type:'itemAccepted',turnId:turn,itemId:randomUUID(),kind:{type:'providerNative',itemType:'reasoning'},text:'',phase:null,source:{attemptId:randomUUID(),ordinal:0,providerItemId:'opaque-fixture',providerDataJson:owned.toJson()}}],null,'automatic');
 assert.equal((await search(database,'opaque-only-needle')).hits.length,0);await database.withGuard(async guard=>{assert.equal(Number(await scalar(guard.raw,'select count(*) from agent_reasoning_parts')),3);assert.equal(Number(await scalar(guard.raw,'select count(*) from agent_search_messages where item_id=?1',[empty])),0);await assertFk(guard.raw);});
 await database.withGuard(guard=>guard.raw.run('delete from agent_conversations where id=?1',[id]));await database.withGuard(async guard=>{assert.equal(Number(await scalar(guard.raw,'select count(*) from agent_reasoning_parts')),0);await assertFk(guard.raw);});await database.shutdown();
});
test('real_208_completion_and_pending_suffix_backfill_parts_on_209_210_factory_upgrade',async()=>{
 const{factory}=await import('./reasoning-upgrade-fixture.mts');
 const root=await rootDir(),file=path.join(root,'research-assistant.sqlite3'),sql=await sqlite3.open(file);await migrateThrough(sql,208);await backfillMigrationChecksums(sql);let database=await Database.open(sql,path.join(root,'data-log'));
 const id=randomUUID(),turn=randomUUID(),item=randomUUID(),expected=await write(database,id,0n,[accepted(turn,item,'你🙂\0second',[part('-9223372036854775808',0,Buffer.byteLength('你🙂\0')),part('7',Buffer.byteLength('你🙂\0'),Buffer.byteLength('second'))])],'208 backfill fixture','immediate');
 const pending=randomUUID();expected.push(...await write(database,id,1n,[accepted(turn,pending,'pending',[part('9007199254740993',0,Buffer.byteLength('pending'))])],null,'automatic'));assert.ok(database.owner);await database.owner.close(false);await sql.close();
 const old=await sqlite3.open(file);assert.equal(Number(await scalar(old,'select max(version) from schema_migrations')),208);assert.equal(Number(await scalar(old,'select materialized_position from data_runtime_state')),1);assert.equal(Number(await scalar(old,"select count(*) from sqlite_schema where name='agent_reasoning_parts'")),0);await old.close();
 let store=await factory(root);database=store.sharedAgentConnection();await database.withGuard(async guard=>{const sql=guard.raw;assert.equal(Number(await scalar(sql,'select max(version) from schema_migrations where version in (208,209,210)')),210);assert.equal(Number(await scalar(sql,'select count(*) from agent_reasoning_parts')),3);assert.equal(await scalar(sql,'select summary_index from agent_reasoning_parts where item_id=?1 and part_ordinal=0',[item]),'-9223372036854775808');assertEvents(await history(sql,id),expected);await assertFk(sql);});
 assert.equal((await search(database,'second')).hits[0].item_id,item);assert.equal((await search(database,'second')).hits[0].excerpt,'second');assert.equal((await search(database,'pending')).hits[0].item_id,pending);await database.shutdown();
 store=await factory(root);database=store.sharedAgentConnection();assert.equal((await search(database,'second')).hits[0].excerpt,'second');await database.withGuard(async guard=>assertEvents(await history(guard.raw,id),expected));await database.shutdown();
});
