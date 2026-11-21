import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {encodeJsonValue,decodeJsonValue,isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DataError} from '../../src/data-interface/error.mts';
import {assertDatabaseOperationsReleased,closeFixtureDatabase,openFixtureDatabase} from '../original/database-fixture-owner.mts';
import {TempDir} from '../original/runtime-plugins/general-original/fixture.mts';
import {platform as tasks} from '../original/runtime-plugins/literature-trace/save-original-task-node.mts';
import {typedScalar,typedRowValues,typedArrayRows} from '../original/sqlite-values.mts';
import {authoredMergeUndoCases,preparedUndo,observationKey,contractReply} from '../original/runtime-plugins/general-duplicates-original/undo-policy-fixture.mts';

async function fixture(t:TestContext){
  const directory=await TempDir.new();let database:Awaited<ReturnType<typeof openFixtureDatabase>>|undefined;
  t.after(async()=>{if(database)await closeFixtureDatabase(database);await directory[Symbol.asyncDispose]();});
  const filename=path.join(directory.path,'store.sqlite3'),log=path.join(directory.path,'data-log');
  database=await openFixtureDatabase(filename,log);return{database,filename,log};
}

test('original final-owner proof rejects admitted and queued guards until both release',async t=>{
  const {database}=await fixture(t);assertDatabaseOperationsReleased(database);
  const first=await database.lock(),queued=database.lock();
  try{assert.throws(()=>assertDatabaseOperationsReleased(database),/accepted admission/u);}finally{await first.close();}
  const second=await queued;
  try{assert.throws(()=>assertDatabaseOperationsReleased(database),/accepted admission/u);}finally{await second.close();}
  assertDatabaseOperationsReleased(database);
});

test('cancelled fixture observer cannot hide retained SQL/admission ownership or permit early close',async t=>{
  const {database,filename,log}=await fixture(t),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const caller=tasks.spawn(()=>database.withGuard(async guard=>{await guard.raw.exec("create table owner_fixture(value text);insert into owner_fixture values('retained original value');");entered.resolve();await release.promise;return 23;}));
  await entered.promise;caller.abort();await assert.rejects(caller.promise,tasks.isCancelled);
  const closing=database.close();
  try{assert.throws(()=>assertDatabaseOperationsReleased(database),/accepted admission/u);assert.equal(await tasks.pollPending(closing),true);}finally{release.resolve();}
  await closing;assert.deepEqual(await caller.settled,{status:'fulfilled',value:23});assertDatabaseOperationsReleased(database);
  const reopened=await openFixtureDatabase(filename,log);
  try{await reopened.withGuard(async guard=>assert.deepEqual(await guard.raw.get('select value from owner_fixture'),{value:'retained original value'}));}finally{await closeFixtureDatabase(reopened);}
});

test('actual admission rejection and queued inspection both release their queue reservation',async t=>{
  const {database}=await fixture(t);assert.ok(database.owner);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),failure=new Error('synthetic queued inspection failure');
  const pending=database.owner.inspectionGuard(async()=>{entered.resolve();await release.promise;throw failure;}),rejected=assert.rejects(pending,cause=>cause===failure);
  await entered.promise;const queued=database.owner.inspect();
  try{assert.equal(database.raw.isIdle(),true);assert.throws(()=>assertDatabaseOperationsReleased(database),/accepted admission/u);}finally{release.resolve();}
  await rejected;await queued;assertDatabaseOperationsReleased(database);
});

test('original owner proof independently refuses a retained physical SQL mutex',async t=>{
  const {database}=await fixture(t);assert.ok(database.owner);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const pending=database.raw.run(async()=>{entered.resolve();await release.promise;});await entered.promise;
  try{assert.equal(database.owner.operationsIdle(),true);assert.throws(()=>assertDatabaseOperationsReleased(database),/accepted SQL/u);}finally{release.resolve();}
  await pending;assertDatabaseOperationsReleased(database);
});

test('fenced original drop verifies physical closure before reopening the exact SQL/log pair',async t=>{
  const {database,filename,log}=await fixture(t),guard=await database.lock();guard.requireRecovery();await guard.close();
  await assert.rejects(database.lock());assertDatabaseOperationsReleased(database);await closeFixtureDatabase(database);
  await database.raw.runForDrop(async sql=>assert.equal(sql.open,false));
  const reopened=await openFixtureDatabase(filename,log);
  try{assertDatabaseOperationsReleased(reopened);await reopened.withGuard(async guard=>assert.equal(guard.raw.open,true));}finally{await closeFixtureDatabase(reopened);}
});

test('original drop keeps SQL/log cleanup diagnostics instead of treating them as a recovery fence',async t=>{
  const {database}=await fixture(t);
  for(const kind of ['Sql','Log'] as const){
    const failure=new DataError(kind,'synthetic final close failure');
    Object.defineProperty(database,'close',{configurable:true,value:()=>Promise.reject(failure)});
    try{await assert.rejects(closeFixtureDatabase(database),cause=>cause===failure);}finally{Reflect.deleteProperty(database,'close');}
  }
});

test('original scalar retains integer precision, REAL identity and the first physical column',async t=>{
  const {database}=await fixture(t);
  await database.withGuard(async guard=>{
    const sql=guard.raw;
    assert.equal(await typedScalar(sql,'select 1 as same,2 as same'),1n);
    assert.equal(await typedScalar(sql,'select 1.0'),1);
    assert.equal(await typedScalar(sql,'select ?1',[9223372036854775807n]),9223372036854775807n);
    assert.equal(await typedScalar(sql,"select '1'"),'1');assert.deepEqual(await typedScalar(sql,"select x'31'"),Buffer.from('1'));
    assert.equal(await typedScalar(sql,'select null'),null);
    assert.equal(await typedScalar(sql,"select 1,cast(x'ff' as text)"),1n,'unused later TEXT must not be decoded');
    assert.deepEqual(await typedRowValues(sql,'select 1 as same,1.0 as same'),[1n,1]);
    const statement=await sql.prepare('select 1,1.0 union all select 2,2.0');
    try{assert.deepEqual(await typedArrayRows(statement,[]),[[1n,1],[2n,2]]);}finally{await statement.finalize();}
  });
});

test('one authored Core undo reply binds UUID identities and exact bytes while unknown inputs still fail',()=>{
  const cases=authoredMergeUndoCases();assert.equal(cases.length,1);const entry=cases[0];assert.ok(isJsonObject(entry)&&entry.input!==undefined);
  const originalIds=observationKey(entry.input,false)[1],freshIds=originalIds.map(()=>randomUUID());let raw=Buffer.from(encodeJsonValue(entry.input)).toString();
  for(const[index,original]of originalIds.entries()){const fresh=freshIds[index];assert.ok(fresh);raw=raw.replaceAll(original,fresh);}
  const prepared=preparedUndo(raw);assert.equal(prepared.snapshotSha256,createHash('sha256').update(raw).digest('hex'));assert.deepEqual(prepared.classification?.nal?.deleteStatementIds,[freshIds[0]]);
  const unknown=decodeJsonValue(Buffer.from(raw));assert.ok(isJsonObject(unknown));assert.throws(()=>contractReply('undo',{...unknown,candidateId:'unrecorded Core candidate'}),/unrecorded duplicate policy fixture/u);
});
