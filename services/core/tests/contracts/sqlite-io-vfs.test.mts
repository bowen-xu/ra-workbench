import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
const libraryPath=process.platform==='darwin'?'/usr/lib/libsqlite3.dylib':'libsqlite3.so.0';
async function directory(){return mkdtemp(path.join(os.tmpdir(),'ra-sqlite-vfs-'));}
const snapshot=(state:SharedArrayBuffer)=>Array.from(new BigUint64Array(state),(_value,index)=>Atomics.load(new BigUint64Array(state),index));

test('worker VFS observes physical WAL writes and syncs, excludes reads, and survives checkpoint/cold reopen',async()=>{
 const root=await directory(),filename=path.join(root,'log.sqlite'),state=new SharedArrayBuffer(40);
 try{
  const db=await WorkerConnection.open(filename,{libraryPath,ioCounters:state});
  try{
   await db.exec('pragma journal_mode=wal; pragma synchronous=full; pragma wal_autocheckpoint=0; create table data(value blob)');
   const initialized=snapshot(state);assert.ok(initialized[0]!>0n&&initialized[1]!>0n&&initialized[3]!>0n);assert.equal(initialized[2],0n);assert.equal(initialized[4],0n);
   const bytes=Buffer.alloc(65536,0x61);await db.run('insert into data values(?)',bytes);const committed=snapshot(state);assert.ok(committed[0]!>initialized[0]!&&committed[1]!>initialized[1]!&&committed[3]!>initialized[3]!);
   assert.ok((await readFile(filename+'-wal')).length>0);assert.equal((await db.get<{bytes:number}>('select length(value) as bytes from data'))?.bytes,bytes.length);assert.deepEqual(snapshot(state),committed);
   await db.exec('pragma wal_checkpoint(truncate)');assert.ok(snapshot(state)[1]!>committed[1]!);
  }finally{await db.close();}
  const closed=snapshot(state),reopened=await WorkerConnection.open(filename,{libraryPath,ioCounters:state});
  try{assert.equal((await reopened.get<{bytes:number}>('select length(value) as bytes from data'))?.bytes,65536);}finally{await reopened.close();}
  assert.ok(snapshot(state)[0]!>=closed[0]!);assert.equal(snapshot(state)[2],0n);assert.equal(snapshot(state)[4],0n);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('observed connections have distinct physical counters and do not replace the process default VFS',async()=>{
 const root=await directory(),first=new SharedArrayBuffer(40),second=new SharedArrayBuffer(40);
 try{
  await using a=await WorkerConnection.open(path.join(root,'a.sqlite'),{libraryPath,ioCounters:first});
  await using b=await WorkerConnection.open(path.join(root,'b.sqlite'),{libraryPath,ioCounters:second});
  await using unobserved=await WorkerConnection.open(path.join(root,'plain.sqlite'),{libraryPath});
  await a.exec('create table a(value); insert into a values(1)');const one=snapshot(first),two=snapshot(second);
  await b.exec('create table b(value); insert into b values(2)');assert.deepEqual(snapshot(first),one);assert.ok(snapshot(second)[0]!>two[0]!);
  const after=snapshot(second);await unobserved.exec('create table plain(value); insert into plain values(3)');assert.deepEqual(snapshot(first),one);assert.deepEqual(snapshot(second),after);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('observed open rejects invalid counter memory and an unwritable parent, then another owner opens normally',async()=>{
 await assert.rejects(WorkerConnection.open(':memory:',{libraryPath,ioCounters:new SharedArrayBuffer(8)}));
 const root=await directory();try{
  await assert.rejects(WorkerConnection.open(path.join(root,'missing','log.sqlite'),{libraryPath,ioCounters:new SharedArrayBuffer(40)}));
  await using db=await WorkerConnection.open(path.join(root,'good.sqlite'),{libraryPath,ioCounters:new SharedArrayBuffer(40)});await db.exec('create table good(value)');
 }finally{await rm(root,{recursive:true,force:true});}
});

// RLIMIT_FSIZE and SIGXFSZ are verified against the current macOS SDK.
test('actual child file-size exhaustion increments VFS writeErrors and rolls back the statement', {skip:process.platform!=='darwin'}, async()=>{
 const root=await directory();try{
  const extension=import.meta.url.endsWith('.mts')?'.mts':'.mjs', child=fileURLToPath(new URL('./sqlite-io-write-limit-child'+extension,import.meta.url));
  const nodeArguments=extension==='.mts'?['--experimental-transform-types',child,root]:['--no-experimental-strip-types',child,root];
  const result=await promisify(execFile)(process.execPath,nodeArguments,{timeout:15000,maxBuffer:65536});
  const observed:unknown=JSON.parse(result.stdout.trim());assert.ok(typeof observed==='object'&&observed!==null&&'closed'in observed&&observed.closed===true&&'writeErrors'in observed&&typeof observed.writeErrors==='string'&&BigInt(observed.writeErrors)>0n);
 }finally{await rm(root,{recursive:true,force:true});}
});
