// Direct port: plugin_resources/read_only/f64_bits_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DataRowsSerde} from '@research-assistant/workbench-backend-sdk/data';
import {readOnConnection} from '../../services/core/src/data-interface/plugin-resources.mts';
import {resource,call,text,cell,rejected} from './data-migration-original-plugin-resource-fixture.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import type {AcceptedDataResource} from '../../services/core/src/runtime-plugins/data.mts';
function bits(value: number): string{const bytes=Buffer.alloc(8);bytes.writeDoubleBE(value);return bytes.toString('hex');}
const read=(db:Connection,data:AcceptedDataResource)=>readOnConnection(db,data,call(data,[]),'all',['F64Bits']);
test('float_bits_keep_original_numeric_conversion_and_private_text_wire_exactly',async()=>{
 const db=await sqlite3.open(':memory:');db.configure('integerMode','bigint');await db.exec('create table numbers(value);');const values=['3fefffffffffffff','0b777f245544ff83','0000000000000001'].map(hex=>Buffer.from(hex,'hex').readDoubleBE());values.push(-Number.MAX_VALUE,Number.MAX_VALUE);for(const value of values)await db.run('insert into numbers values(?1)',value);await db.run('insert into numbers values(?1)',9223372036854775807n);
 const sql='select value from numbers order by rowid';const original=(await db.all(sql)).map(row=>Number(row.value));const data=await resource(sql,[text()]);assert.deepEqual(data.grant().columns,[text()]);const rows=await read(db,data);assert.deepEqual(rows.rows,original.map(value=>[cell(bits(value))]));assert.deepEqual(rows.rows[0],[cell('3fefffffffffffff')]);assert.deepEqual(rows.rows[1],[cell('0b777f245544ff83')]);
 const decoded=DataRowsSerde.decode(DataRowsSerde.encode(rows));assert.deepEqual(decoded,rows);for(let index=0;index<decoded.rows.length;index++){const value=decoded.rows[index][0];assert.equal(value.kind,'text');assert.match(value.value,/^[0-9a-f]{16}$/);assert.equal(value.value,bits(original[index]));}assert.equal(db.inTransaction,false);await db.close();
});
test('float_bits_do_not_add_finite_or_range_validation_to_row_get',async()=>{
 const db=await sqlite3.open(':memory:');for(const sql of ['select 1e999','select -1e999','select -0.0','select -7']){const original=Number(Object.values((await db.get(sql))??{})[0]);const data=await resource(sql,[text()]);assert.deepEqual((await read(db,data)).rows,[[cell(bits(original))]]);}await db.close();
});
test('float_bits_preserve_invalid_storage_and_first_column_first_row_failures',async()=>{
 const db=await sqlite3.open(':memory:');for(const sql of ['select null',"select '0.72'","select x'01'"]){const error=await rejected(read(db,await resource(sql,[text()])));assert.equal(error.code,'plugin_data_sql_failed');assert.equal(error.phase,'read');assert.equal(error.safeCause,'invalid_column_type');}
 const data=await resource("select null,cast(x'80' as text) union all select abs(-9223372036854775808),'later private body'",[text(),text()]);const error=await rejected(readOnConnection(db,data,call(data,[]),'all',['F64Bits','String']));assert.equal(error.safeCause,'invalid_column_type');assert.equal(error.sqliteCode,undefined);assert.equal(JSON.stringify(error).includes('later private body'),false);await db.close();
});
test('float_bits_require_the_fixed_private_text_column_grant',async()=>{
 const db=await sqlite3.open(':memory:');for(const field of [{dataType:'real' as const,nullable:false},text(true)]){const error=await rejected(read(db,await resource('select 0.72',[field])));assert.equal(error.code,'plugin_data_call_invalid');assert.equal(error.safeCause,'column_codec_mismatch');}await db.close();
});
