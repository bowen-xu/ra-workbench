import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {LogIoCounters} from '@research-assistant/data-runtime';
import {openPairObserved} from '../original/cfg-test-helpers/bootstrap.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {AsyncMutex} from '../../src/storage/synchronization.mts';

async function fixture(){
 const root=await mkdtemp(path.join(os.tmpdir(),'ra-log-io-'));
 const sql=await openFixtureConnection(path.join(root,'projection.sqlite'));
 try{await migrate(sql);}catch(cause){await sql.close();await rm(root,{recursive:true,force:true});throw cause;}
 return{root,raw:new AsyncMutex(sql),sql,filename:path.join(root,'log.sqlite'),async[Symbol.asyncDispose](){await sql.close();await rm(root,{recursive:true,force:true});}};
}
function released<T>(raw:AsyncMutex<T>){const guard=raw.tryAcquire();assert.ok(guard,'bootstrap retained the original SQL mutex');guard.release();}

test('original observed bootstrap shares actual VFS write/sync counters through append and cold reopen',async()=>{
 await using f=await fixture();const io=new LogIoCounters(),log=await openPairObserved(f.raw,f.filename,io);released(f.raw);
 try{
  const initial=io.snapshot();assert.ok(initial.writeCalls>0n&&initial.writeBytes>0n&&initial.syncCalls>0n);assert.equal(initial.writeErrors,0n);assert.equal(initial.syncErrors,0n);
  const bytes=Buffer.from('original synthetic retained log payload');await log.append(1n,bytes,false);const written=io.snapshot();assert.ok(written.writeCalls>initial.writeCalls&&written.writeBytes>initial.writeBytes);
  await log.sync();const synced=io.snapshot();assert.ok(synced.syncCalls>written.syncCalls);assert.equal((await log.head()).synced,1n);
  assert.deepEqual((await log.readRange(1n,1,1024))[0]?.payload,bytes);assert.deepEqual(io.snapshot(),synced);
 }finally{await log.close();}
 const closed=io.snapshot();await f.sql.exec('create table unobserved_probe(value); insert into unobserved_probe values(1)');assert.deepEqual(io.snapshot(),closed);
 const next=new LogIoCounters(),reopened=await openPairObserved(f.raw,f.filename,next);
 try{assert.equal((await reopened.head()).position,1n);assert.equal((await reopened.readRange(1n,1,1024))[0]?.payload.toString(),'original synthetic retained log payload');}finally{await reopened.close();}
 assert.deepEqual(io.snapshot(),closed);released(f.raw);
});

test('post-open original pairing failure closes observed log and releases SQL admission before retry',async()=>{
 await using f=await fixture();await f.sql.run('update data_projection_control set coalesce_text=1 where singleton=1');const io=new LogIoCounters();
 await assert.rejects(openPairObserved(f.raw,f.filename,io),/unfinished projection control/u);released(f.raw);assert.ok(io.snapshot().writeCalls>0n);
 const closed=io.snapshot();await f.sql.run('update data_projection_control set coalesce_text=0 where singleton=1');const next=new LogIoCounters(),log=await openPairObserved(f.raw,f.filename,next);
 try{assert.equal((await log.head()).position,0n);}finally{await log.close();}
 assert.deepEqual(io.snapshot(),closed);released(f.raw);
});

test('original orphan rejection preserves file bytes and performs no observed log writes',async()=>{
 await using f=await fixture();const bytes=Buffer.from('synthetic unpaired bytes');await writeFile(f.filename,bytes);const io=new LogIoCounters();
 await assert.rejects(openPairObserved(f.raw,f.filename,io),/log exists without its SQL epoch/u);released(f.raw);
 assert.deepEqual(io.snapshot(),{writeCalls:0n,writeBytes:0n,writeErrors:0n,syncCalls:0n,syncErrors:0n});assert.deepEqual(await readFile(f.filename),bytes);
});

test('shared counters retain delegated short-write and error identity without counting failed partial bytes',async()=>{
 const io=new LogIoCounters(),borrowed=new LogIoCounters(io.sharedState()),failure=new Error('synthetic delegated failure');
 assert.equal(await io.write(async()=>2),2);await assert.rejects(borrowed.write(async()=>{throw failure;}),cause=>cause===failure);
 await borrowed.sync(async()=>undefined);await assert.rejects(io.sync(async()=>{throw failure;}),cause=>cause===failure);
 assert.deepEqual(io.snapshot(),{writeCalls:2n,writeBytes:2n,writeErrors:1n,syncCalls:2n,syncErrors:1n});assert.deepEqual(borrowed.snapshot(),io.snapshot());
 assert.throws(()=>new LogIoCounters(new SharedArrayBuffer(8)),/LOG_IO_COUNTERS_INVALID/u);
});
