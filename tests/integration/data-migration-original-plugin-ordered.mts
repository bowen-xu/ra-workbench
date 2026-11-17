// Direct port: plugin_resources/read_only/ordered_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {readOnConnection,readOnConnectionInOrder} from '../../services/core/src/data-interface/plugin-resources.mts';
import {PackageFixture,resource,call,text,integer,cell,rejected} from './data-migration-original-plugin-resource-fixture.mts';
test('fixed_column_order_preserves_the_original_first_conversion_failure',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select 2147483648,null',[integer(true),text()]);const request=call(data,[]);const natural=await rejected(readOnConnection(db,data,request,'all',['OptionalI32','String']));assert.equal(natural.code,'plugin_data_sql_failed');assert.equal(natural.phase,'read');assert.equal(natural.safeCause,'integral_value_out_of_range');
 const ordered=await rejected(readOnConnectionInOrder(db,data,request,'all',['OptionalI32','String'],[1,0]));assert.equal(ordered.code,'plugin_data_sql_failed');assert.equal(ordered.phase,'read');assert.equal(ordered.safeCause,'invalid_column_type');assert.equal(ordered.sqliteCode,undefined);assert.equal(ordered.sqliteExtendedCode,undefined);assert.equal(db.inTransaction,false);await db.close();
});
test('ordered_conversion_keeps_sql_column_positions_and_original_row_policies',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource("select 'first',7,'last' union all select cast(x'80' as text),8,'later'",[text(),integer(),text()]);const codecs=['String','I64','String'] as const;
 for(const policy of ['firstOptional','firstRequired'] as const)assert.deepEqual((await readOnConnectionInOrder(db,data,call(data,[]),policy,codecs,[2,0,1])).rows,[[cell('first'),cell(7n),cell('last')]]);
 assert.equal((await rejected(readOnConnectionInOrder(db,data,call(data,[]),'all',codecs,[2,0,1]))).safeCause,'column_conversion_failed');const absent=await resource("select 'empty',0,'empty' where 0",[text(),integer(),text()]);assert.equal((await rejected(readOnConnectionInOrder(db,absent,call(absent,[]),'firstRequired',codecs,[2,0,1]))).safeCause,'query_returned_no_rows');assert.equal(db.inTransaction,false);await db.close();
});
test('invalid_column_orders_are_rejected_before_stepping_the_statement',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select abs(-9223372036854775808),7',[integer(),integer()]);for(const order of [[],[0],[0,0],[0,2],[Number.MAX_SAFE_INTEGER,0],[0,1,2]]){const error=await rejected(readOnConnectionInOrder(db,data,call(data,[]),'all',['I64','I64'],order));assert.equal(error.code,'plugin_data_call_invalid');assert.equal(error.phase,'validate');assert.equal(error.safeCause,'column_order_mismatch');assert.equal(error.sqliteCode,undefined);assert.equal(error.sqliteExtendedCode,undefined);}await db.close();
});
test('ordered_reader_preserves_resource_authorization_and_codec_contracts',async()=>{
 const db=await sqlite3.open(':memory:');await db.exec("create table items(value text);insert into items values('retained');");const packageFixture=await PackageFixture.create([['write.sql','delete from items']]);const mutation=await packageFixture.resource('write.sql','write',[],[]);assert.equal((await rejected(readOnConnectionInOrder(db,mutation,call(mutation,[]),'all',[],[]))).safeCause,'resource_access_mismatch');assert.equal((await db.get('select count(*) as count from items'))?.count,1);
 const data=await resource('select value from items',[text()]);assert.equal((await rejected(readOnConnectionInOrder(db,data,call(data,[]),'all',['I64'],[]))).safeCause,'column_codec_mismatch');assert.equal(db.inTransaction,false);await db.close();
});
