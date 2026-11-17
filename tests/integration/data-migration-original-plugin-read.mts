// Direct port: data_interface/plugin_resources/read_only/tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {readIn,readOnConnection} from '../../services/core/src/data-interface/plugin-resources.mts';
import type {ColumnCodec} from '../../services/core/src/data-interface/plugin-resources/read-only.mts';
import {PackageFixture,resource,call,text,integer,cell,rejected} from './data-migration-original-plugin-resource-fixture.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import type {AcceptedDataResource} from '../../services/core/src/runtime-plugins/data.mts';
const read=(db:Connection,data:AcceptedDataResource,policy:'all'|'firstOptional'|'firstRequired',codecs:readonly ColumnCodec[])=>readOnConnection(db,data,call(data,[]),policy,codecs);
test('connection_reads_neither_start_nor_finish_the_callers_transaction',async()=>{
 const db=await sqlite3.open(':memory:');await db.exec("create table items(value text);insert into items values('committed');");const data=await resource('select value from items order by rowid',[text()]);assert.deepEqual((await read(db,data,'all',['String'])).rows,[[cell('committed')]]);assert.equal(db.inTransaction,false);
 await db.exec("begin immediate;insert into items values('uncommitted');");assert.deepEqual((await read(db,data,'all',['String'])).rows[1],[cell('uncommitted')]);assert.equal(db.inTransaction,true);await db.exec('rollback;');assert.equal((await read(db,data,'all',['String'])).rows.length,1);await db.close();
});
test('original_transactional_read_keeps_full_width_integer_values',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select -9223372036854775808,null,9223372036854775807',[integer(),integer(true),integer()]);await db.exec('begin;');assert.deepEqual((await readIn(db,data,call(data,[]))).rows,[[cell(-9223372036854775808n),cell(null),cell(9223372036854775807n)]]);assert.equal(db.inTransaction,true);await db.exec('rollback;');assert.equal(db.inTransaction,false);await db.close();
});
test('first_optional_does_not_step_a_later_row_and_absence_is_empty',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select 7 union all select abs(-9223372036854775808)',[integer()]);assert.deepEqual((await read(db,data,'firstOptional',['U64'])).rows,[[cell(7n)]]);const failure=await rejected(read(db,data,'all',['U64']));assert.equal(failure.code,'plugin_data_sql_failed');assert.ok(failure.sqliteCode);const absent=await resource('select abs(-9223372036854775808) where 0',[integer()]);assert.equal((await read(db,absent,'firstOptional',['U64'])).rows.length,0);assert.equal(db.inTransaction,false);await db.close();
});
test('codecs_preserve_rusqlite_integer_options_and_nonzero_boolean_rules',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource("select 'raw text',null,2147483647,null,9223372036854775807,7,-2,0",[text(),text(true),integer(true),integer(true),integer(),integer(),integer(),integer()]);assert.deepEqual((await read(db,data,'all',['String','OptionalString','OptionalI32','OptionalI32','U64','Bool','Bool','Bool'])).rows,[[cell('raw text'),cell(null),cell(2147483647n),cell(null),cell(9223372036854775807n),cell(1n),cell(1n),cell(0n)]]);
 const optional=await resource("select ' raw ',-2147483648,0",[text(true),integer(true),integer()]);assert.deepEqual((await read(db,optional,'all',['OptionalString','OptionalI32','U64'])).rows,[[cell(' raw '),cell(-2147483648n),cell(0n)]]);
 const invalid:readonly (readonly [string,ColumnCodec,ReturnType<typeof text>])[]=[['select 2147483648','OptionalI32',integer(true)],['select -2147483649','OptionalI32',integer(true)],['select -1','U64',integer()],['select 9223372036854775808','U64',integer()],['select 1.0','OptionalI32',integer(true)],['select null','U64',integer()],["select '1'",'OptionalI32',integer(true)],['select null','String',text()],['select 1.0','Bool',integer()],["select '1'",'Bool',integer()],['select null','Bool',integer()]];
 for(const [sql,codec,field] of invalid){const error=await rejected(read(db,await resource(sql,[field]),'all',[codec]));assert.equal(error.code,'plugin_data_sql_failed');assert.equal(error.phase,'read');}await db.close();
});
test('all_keeps_original_row_order_and_decodes_columns_before_later_rows',async()=>{
 const db=await sqlite3.open(':memory:');const ordered=await resource('select 4 union all select 2 union all select 9',[integer()]);assert.deepEqual((await read(db,ordered,'all',['U64'])).rows,[[cell(4n)],[cell(2n)],[cell(9n)]]);
 const bad=await resource("select 2147483648,null union all select abs(-9223372036854775808),'later private body'",[integer(true),text()]);const failure=await rejected(read(db,bad,'all',['OptionalI32','String']));assert.equal(failure.safeCause,'integral_value_out_of_range');assert.equal(failure.sqliteCode,undefined);const second=await resource('select 1,null',[integer(true),text()]);assert.equal((await rejected(read(db,second,'all',['OptionalI32','String']))).safeCause,'invalid_column_type');await db.close();
});
test('read_only_uses_the_original_grant_statement_and_safe_error_boundaries',async()=>{
 const db=await sqlite3.open(':memory:');await db.exec("create table items(value text);insert into items values('private body');");const packageFixture=await PackageFixture.create([['write.sql','delete from items']]);const write=await packageFixture.resource('write.sql','write',[],[]);assert.equal((await rejected(read(db,write,'all',[]))).safeCause,'resource_access_mismatch');
 const disguised=await resource('delete from items returning value',[text()]);assert.equal((await rejected(read(db,disguised,'all',['String']))).code,'plugin_data_statement_incompatible');assert.equal((await db.get('select count(*) as count from items'))?.count,1);const good=await resource('select value from items',[text()]);assert.equal((await rejected(read(db,good,'all',['U64']))).safeCause,'column_codec_mismatch');
 const invalid=await resource('select PRIVATE_SQL_BODY from missing_private_table',[text()]);const error=await rejected(read(db,invalid,'all',['String']));assert.equal(error.code,'plugin_data_sql_failed');assert.equal(error.phase,'prepare');assert.ok(error.sqliteCode&&error.sqliteExtendedCode!==undefined);const wire=JSON.stringify(error);for(const privateValue of ['PRIVATE_SQL_BODY','missing_private_table','private body'])assert.equal(wire.includes(privateValue),false);
 const invalidText=await resource("select cast(x'80' as text)",[text()]);const decode=await rejected(read(db,invalidText,'all',['String']));assert.equal(decode.safeCause,'column_conversion_failed');assert.equal(decode.sqliteCode,undefined);assert.equal(decode.sqliteExtendedCode,undefined);assert.equal(db.inTransaction,false);await db.close();
});
