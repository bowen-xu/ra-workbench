// Direct port: core/data_interface/value_functions/tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {register} from '../../services/core/src/data-interface/value-functions.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
test('unicode_and_nul_text_keep_the_complete_original_characters',async()=>{
 const db=await sqlite3.open(':memory:');await register(db);
 const row=await db.get('select data_text_trim_v1(?1) as trimmed,data_text_char_count_v1(?2) as count,data_text_prefix_v1(?2,3) as prefix,data_text_trim_end_matches_v1(?3,?4) as ending,data_text_collapse_whitespace_v1(?5) as collapsed,data_text_lowercase_v1(?6) as lower',
 '\u2003纸\0字\u2003','纸\0🦀字','纸`🦀``','`🦀','\u2003纸\0字\t\n另\u00a0一\u2003','ΟΣ İ');
 assert.deepEqual(row,{trimmed:'纸\0字',count:4,prefix:'纸\0🦀',ending:'纸',collapsed:'纸\0字 另 一',lower:'ος i\u0307'});
 for(const count of [0n,9223372036854775807n])assert.equal((await db.get('select data_text_prefix_v1(?1,?2) as value','纸\0字',count))?.value,count===0n?'':'纸\0字');await db.close();
});
test('quote_and_hash_match_exact_utf8_bytes_including_after_nul',async()=>{
 const db=await sqlite3.open(':memory:');await register(db);const row=await db.get('select data_json_quote_v1(?1) as quoted,data_sha256_v1(?2) as hash','纸\0字\n"\\','a\0b');
 assert.equal(row?.quoted,'"纸\\u0000字\\n\\"\\\\"');assert.equal(row?.hash,'59b271ae1bbcb1d31d41929817f4b16fb439eb4f31520b5ad1d5ce98920a7138');
 assert.equal((await db.get("select data_sha256_v1('') as value"))?.value,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');await db.close();
});
test('invalid_types_and_invalid_utf8_are_rejected_without_sqlite_coercion_or_input_text',async()=>{
 const db=await sqlite3.open(':memory:');await register(db);
 for(const name of ['data_text_trim_v1','data_text_char_count_v1','data_text_collapse_whitespace_v1','data_text_lowercase_v1','data_json_quote_v1','data_sha256_v1'])for(const arg of ['null','42','1.5',"x'610062'","cast(x'ff' as text)"])await assert.rejects(db.get(`select ${name}(${arg})`),/DATA_VALUE_FUNCTION_INVALID/);
 for(const sql of ["select data_text_prefix_v1('text',-1)","select data_text_prefix_v1('text','2')","select data_text_prefix_v1('text',2.0)","select data_text_prefix_v1(null,2)","select data_text_prefix_v1('text',null)","select data_text_trim_end_matches_v1(7,'x')","select data_text_trim_end_matches_v1('x',7)"])await assert.rejects(db.get(sql));
 await assert.rejects(db.get('select data_text_trim_v1(cast(?1 as text))',Buffer.from([255])),error=>!String(error).includes('255')&&String(error).includes('utf8-text'));
 assert.equal(db.inTransaction,false);assert.equal((await db.get("select data_text_char_count_v1('仍可用') as value"))?.value,3);await db.close();
});
test('exact_function_flags_allow_existing_schema_execution_with_trusted_schema_off',async()=>{
 const db=await sqlite3.open(':memory:');await register(db);await register(db);const rows=await db.all("select name,narg,flags from pragma_function_list where name like 'data_%_v1' order by name");assert.equal(rows.length,8);
 for(const row of rows){assert.equal(row.narg,['data_text_prefix_v1','data_text_trim_end_matches_v1'].includes(row.name)?2:1);assert.notEqual(Number(row.flags)&0x800,0);assert.notEqual(Number(row.flags)&0x200000,0);assert.equal(Number(row.flags)&0x80000,0);}
 await db.exec("pragma trusted_schema=off;create table synthetic_values(value text not null);create trigger synthetic_trim after insert on synthetic_values begin update synthetic_values set value=data_text_trim_v1(new.value) where rowid=new.rowid;end;create view synthetic_quoted as select data_json_quote_v1(value) as value from synthetic_values;");
 await db.run('insert into synthetic_values(value) values(?1)','\u2003纸\0字\u2003');assert.equal((await db.get('select value from synthetic_quoted'))?.value,'"纸\\u0000字"');await db.close();
});
test('production_migration_registers_values_on_both_fresh_and_reopened_connections',async()=>{
 const root=fileURLToPath(new URL('../../.tmp/stages-3/original-values/',import.meta.url));await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'case-'));const file=path.join(dir,'synthetic-values.sqlite3');
 for(let i=0;i<2;i++){const db=await sqlite3.open(file);await migrate(db);assert.equal((await db.get('select data_text_char_count_v1(?1) as value','纸\0🦀字'))?.value,4);await db.close();}
});
