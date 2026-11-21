/** A real OS file-size failure, isolated to this disposable child process. */
import assert from 'node:assert/strict';
import path from 'node:path';
import koffi from 'koffi';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
const root=process.argv[2];assert.ok(root&&path.isAbsolute(root));assert.equal(process.platform,'darwin');
const libraryPath='/usr/lib/libsqlite3.dylib',system=koffi.load('/usr/lib/libSystem.B.dylib');
const Limit=koffi.struct({current:'uint64_t',maximum:'uint64_t'});
const get=system.func('getrlimit','int',['int',koffi.out(koffi.pointer(Limit))]);
const set=system.func('setrlimit','int',['int',koffi.pointer(Limit)]);
const original:{current:number|bigint;maximum:number|bigint}={current:0,maximum:0};
assert.equal(get(1,original),0);const state=new SharedArrayBuffer(40);
process.on('SIGXFSZ',()=>undefined);
const db=await WorkerConnection.open(path.join(root,'limited.sqlite'),{libraryPath,ioCounters:state});
try{
 await db.exec('pragma journal_mode=delete; pragma synchronous=full; create table data(value blob)');
 const before=Atomics.load(new BigUint64Array(state),2);assert.equal(set(1,{current:16384n,maximum:original.maximum}),0);
 try{await assert.rejects(db.run('insert into data values(?)',Buffer.alloc(262144,0x61)),cause=>cause instanceof Error&&'code'in cause&&cause.code==='SQLITE_IOERR');}
 finally{assert.equal(set(1,original),0);}
 assert.ok(Atomics.load(new BigUint64Array(state),2)>before,'actual failing xWrite must be counted');
 assert.equal((await db.get<{count:number}>('select count(*) as count from data'))?.count,0);
}finally{assert.equal(set(1,original),0);await db.close();}
console.log(JSON.stringify({writeErrors:Atomics.load(new BigUint64Array(state),2).toString(),closed:!db.open}));
