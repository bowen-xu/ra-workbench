// Direct port: plugin_resources/read_only/required_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {readOnConnection} from '../../services/core/src/data-interface/plugin-resources.mts';
import {resource,call,text,integer,cell,rejected} from './data-migration-original-plugin-resource-fixture.mts';
test('required_first_preserves_query_row_and_does_not_step_later_rows',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select -7 union all select abs(-9223372036854775808)',[integer()]);assert.deepEqual((await readOnConnection(db,data,call(data,[]),'firstRequired',['I64'])).rows,[[cell(-7n)]]);await assert.rejects(readOnConnection(db,data,call(data,[]),'all',['I64']));assert.equal(db.inTransaction,false);await db.close();
});
test('required_absence_is_original_no_rows_error_while_other_policies_stay_empty',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource('select 1 where 0',[integer()]);const failure=await rejected(readOnConnection(db,data,call(data,[]),'firstRequired',['I64']));assert.equal(failure.code,'plugin_data_sql_failed');assert.equal(failure.phase,'read');assert.equal(failure.safeCause,'query_returned_no_rows');assert.equal((await readOnConnection(db,data,call(data,[]),'firstOptional',['I64'])).rows.length,0);assert.equal((await readOnConnection(db,data,call(data,[]),'all',['I64'])).rows.length,0);await db.close();
});
test('i64_codec_keeps_full_width_and_rejects_non_integer_storage_without_coercion',async()=>{
 const db=await sqlite3.open(':memory:');for(const value of ['-9223372036854775808','9223372036854775807']){const data=await resource(`select ${value}`,[integer()]);assert.deepEqual((await readOnConnection(db,data,call(data,[]),'firstRequired',['I64'])).rows,[[cell(BigInt(value))]]);}
 for(const value of ['null','1.5',"'12'","x'01'"]){const data=await resource(`select ${value}`,[integer()]);await assert.rejects(readOnConnection(db,data,call(data,[]),'firstRequired',['I64']));}await db.close();
});
test('nonnullable_i32_keeps_original_width_and_rejects_optional_or_coerced_values',async()=>{
 const db=await sqlite3.open(':memory:');for(const value of ['-2147483648','2147483647']){const data=await resource(`select ${value}`,[integer()]);assert.deepEqual((await readOnConnection(db,data,call(data,[]),'firstRequired',['I32'])).rows,[[cell(BigInt(value))]]);}
 for(const [value,category] of [['-2147483649','integral_value_out_of_range'],['2147483648','integral_value_out_of_range'],['null','invalid_column_type'],['1.5','invalid_column_type'],["'12'",'invalid_column_type'],["x'01'",'invalid_column_type']]){const data=await resource(`select ${value}`,[integer()]);const error=await rejected(readOnConnection(db,data,call(data,[]),'firstRequired',['I32']));assert.equal(error.phase,'read');assert.equal(error.safeCause,category);}assert.equal(db.inTransaction,false);await db.close();
});
test('i32_failure_precedes_later_columns_and_does_not_accept_a_nullable_grant',async()=>{
 const db=await sqlite3.open(':memory:');const data=await resource("select 2147483648,'private invalid zoom'",[integer(),text()]);const error=await rejected(readOnConnection(db,data,call(data,[]),'firstOptional',['I32','F64Bits']));assert.equal(error.safeCause,'integral_value_out_of_range');assert.equal(JSON.stringify(error).includes('private invalid zoom'),false);
 const nullable=await resource('select 1',[integer(true)]);assert.equal((await rejected(readOnConnection(db,nullable,call(nullable,[]),'firstOptional',['I32']))).safeCause,'column_codec_mismatch');await db.close();
});
