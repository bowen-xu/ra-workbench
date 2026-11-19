import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {readObservationRows,type ObservationPolicy} from '../../src/app/literature-catalog-check/sql-observations.mts';
import {rows as mergeRows} from '../../src/app/literature-catalog-check/duplicate-merge-check/readback.mts';

const tagged:ObservationPolicy={real:'taggedBits',blob:'hex',unexpected:'synthetic rejected column'};
async function database(t:TestContext){const db=await sqlite3.open(':memory:');t.after(()=>db.close());return db;}
for(const mode of ['number','mixed','bigint'] as const)test(`physical snapshot preserves SQLite storage classes and restores ${mode} integer mode`,async t=>{
  const db=await database(t);db.configure('integerMode',mode);
  const values=await readObservationRows(db,"select 9223372036854775807 as integer_value,cast(1 as real) as real_value,NULL as absent,?1 as text_value,x'00ff80' as bytes",{...tagged,arguments:['\ufeff原始\0text']});
  assert.deepEqual(values,[{integer_value:9223372036854775807n,real_value:{f64Bits:'3ff0000000000000'},absent:null,text_value:'\ufeff原始\0text',bytes:{blobHex:'00ff80'}}]);assert.equal(db.integerMode,mode);
});
test('each original projection format retains its float representation and empty result',async t=>{
  const db=await database(t),query='select -2.5 as value';
  assert.deepEqual(await readObservationRows(db,query,{...tagged,real:'bits'}),[{value:'c004000000000000'}]);
  assert.deepEqual(await readObservationRows(db,query,{...tagged,real:'number'}),[{value:-2.5}]);
  assert.deepEqual(await readObservationRows(db,'select 1 as value where 0',tagged),[]);
  assert.deepEqual(await readObservationRows(db,"select 1 as duplicate,'last' as duplicate",tagged),[{duplicate:'last'}]);
});
test('rejected column and SQLite step failures release the actual statement and retain the integer policy',async t=>{
  const db=await database(t);db.configure('integerMode','mixed');const prepare=db.prepare.bind(db),statements:Awaited<ReturnType<typeof db.prepare>>[]=[];
  t.mock.method(db,'prepare',async(sql:string)=>{const statement=await prepare(sql);statements.push(statement);return statement;});
  await assert.rejects(readObservationRows(db,'select cast(1 as real) as value',{...tagged,real:'reject'}),{message:tagged.unexpected});
  await assert.rejects(readObservationRows(db,"select x'00' as value",{...tagged,blob:'reject'}),{message:tagged.unexpected});
  await assert.rejects(readObservationRows(db,'select abs(-9223372036854775808) as value',tagged),/integer overflow/u);
  assert.equal(db.integerMode,'mixed');for(const statement of statements)await assert.rejects(statement.get(),/finalized|SQLITE_MISUSE/u);
  assert.deepEqual(await db.get('select 1 as value'),{value:1});
});
test('first-row reads bind the original positional parameters and stop before a later row would fail',async t=>{
  const db=await database(t);const rows=await readObservationRows(db,"select ?1 as value union all select x'01'",{...tagged,blob:'reject',arguments:['first'],first:true});assert.deepEqual(rows,[{value:'first'}]);
});
test('original duplicate-merge readback uses the real driver and its original tagged float/blob contract',async t=>{
  const db=await database(t);assert.deepEqual(await mergeRows(db,"select 9007199254740993 as revision,cast(1 as real) as confidence,x'ffff' as payload"),[{revision:9007199254740993n,confidence:{f64Bits:'3ff0000000000000'},payload:{blobHex:'ffff'}}]);
});

test('original review snapshot and metadata scalar readers execute on the migrated schema through AppStore',async t=>{
  const {openFixtureConnection}=await import('../original/agent/sqlite-fixture-owner.mts');
  const {migrate}=await import('../../src/storage/testing-migrations.mts');
  const {AppStore}=await import('../../src/storage/app-store.mts');
  const {snapshot}=await import('../../src/app/literature-catalog-check/duplicate-review-check/readback.mts');
  const metadata=await import('../../src/app/literature-catalog-check/metadata-check/readback.mts');
  const {mkdir,mkdtemp,rm}=await import('node:fs/promises');const path=await import('node:path');
  const base=path.resolve('.tmp/tests/sql-snapshot-readback');await mkdir(base,{recursive:true});const directory=await mkdtemp(path.join(base,'case-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const db=await openFixtureConnection();await migrate(db);const store=await AppStore.forTest(db,directory);db.configure('integerMode','mixed');
  await db.exec(`create table synthetic_duplicate_review_effects(candidate_id text,kind text);
insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('duplicate-left','document','Left','before','before'),('duplicate-right','document','Right','before','before');
insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,created_at) values('candidate','duplicate-left','duplicate-right','doi',0.875,'before');`);
  const value=await snapshot(store);assert.ok(value!==null&&typeof value==='object');
  assert.deepEqual(Reflect.get(value,'duplicateCandidates'),[{id:'candidate',leftItemId:'duplicate-left',rightItemId:'duplicate-right',reason:'doi',confidenceBits:'3fec000000000000',decision:null,createdAt:'before',decidedAt:null}]);
  assert.equal(await metadata.textValue(store,"select title from bibliographic_items where id='duplicate-left'"),'Left');
  assert.equal(await metadata.integerValue(store,'select 9223372036854775807'),9223372036854775807n);
  await assert.rejects(metadata.textValue(store,'select 1'));
  await assert.rejects(metadata.integerValue(store,"select 'wrong type'"));
  await metadata.exec(store,'update bibliographic_items set title=?1 where id=?2',['Changed','duplicate-left']);
  assert.equal(await metadata.textValue(store,"select title from bibliographic_items where id='duplicate-left'"),'Changed');
  assert.equal(db.integerMode,'mixed');assert.equal(db.inTransaction,false);
});
