import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
function deferred<T>() {let resolve!:(value:T|PromiseLike<T>)=>void,reject!:(reason?:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
class Probe {
  readonly worker:Worker;
  readonly ready=deferred<Record<string,unknown>>();
  readonly gate=deferred<void>();
  readonly exited:Promise<number>;
  private next=0;
  private closed=false;
  private closing:Promise<void>|undefined;
  private readonly pending=new Map<number,ReturnType<typeof deferred<unknown>>>();
  constructor(filename:string){this.worker=new Worker(new URL('./sqlite-callback-worker.mts',import.meta.url),{workerData:{filename}});
    this.worker.on('message',(value:Record<string,unknown>)=>{if(value.type==='ready'){this.ready.resolve(value);return;}if(value.type==='gateEntered'){this.gate.resolve();return;}if(typeof value.id!=='number')return;const pending=this.pending.get(value.id);if(!pending)return;this.pending.delete(value.id);if(value.type==='failure')pending.reject(Object.assign(new Error(String(value.code)),value));else pending.resolve(value.value);});
    this.worker.on('error',cause=>{this.ready.reject(cause);for(const pending of this.pending.values())pending.reject(cause);this.pending.clear();});
    this.exited=new Promise(resolve=>this.worker.once('exit',code=>{this.closed=true;for(const pending of this.pending.values())pending.reject(new Error('SQLITE_PROBE_WORKER_EXITED'));this.pending.clear();resolve(code);}));
  }
  async request(type:string,options:Record<string,unknown>={}){await this.ready.promise;const id=this.next++,pending=deferred<unknown>();this.pending.set(id,pending);this.worker.postMessage({id,type,...options});return pending.promise;}
  close():Promise<void>{return this.closing??=this.finish();}
  private async finish(){if(!this.closed)await this.request('close');assert.equal(await this.exited,0);}
}
async function fixture(t:TestContext){const parent=resolve('.tmp/stages-3/sqlite-callbacks');await mkdir(parent,{recursive:true});const directory=await mkdtemp(join(parent,'probe-'));const filename=join(directory,'probe.sqlite'),probe=new Probe(filename);t.after(async()=>{try{await probe.close();}finally{await rm(directory,{recursive:true,force:true});}});return{probe,filename,directory};}
const authFailure=(cause:unknown)=>cause instanceof Error&&'sqliteCode'in cause&&cause.sqliteCode===23&&'sqliteExtendedCode'in cause&&cause.sqliteExtendedCode===23;

test('native SQLite retains callback counts, real AUTH rejection and innocuous functions on the same connection',{timeout:30000},async t=>{
  const f=await fixture(t),metadata=await f.probe.ready.promise;
  await f.probe.request('exec',{sql:"pragma journal_mode=wal;pragma trusted_schema=off;create table guarded(value integer check(ra_callback_probe()>0));insert into guarded values(1);create virtual table literature_search using fts5(body);"});
  assert.deepEqual(await f.probe.request('query',{sql:"select ra_callback_probe(),typeof(ra_callback_probe()),'a'||char(0)||'b',cast(x'efbfbd' as text)"}),[[9007199254740993n,'integer','a\0b','�']]);
  await assert.rejects(f.probe.request('query',{sql:"select cast(x'ff' as text)"}),/SQLITE_PROBE_INVALID_TEXT/);
  const words=new Int32Array(new SharedArrayBuffer(7*4));await f.probe.request('observe',{buffer:words.buffer,denyBegin:true});
  assert.equal(Atomics.load(words,0),0);await assert.rejects(f.probe.request('exec',{sql:'begin immediate'}),authFailure);assert.equal(Atomics.load(words,1),1);
  await f.probe.request('observe',{buffer:words.buffer,denyFts:true});await assert.rejects(f.probe.request('exec',{sql:"insert into literature_search(body) values('synthetic')"}),authFailure);assert.equal(Atomics.load(words,2),1);
  await f.probe.request('observe',{buffer:words.buffer});assert.deepEqual(await f.probe.request('query',{sql:'select count(*) from guarded'}),[[1n]]);
  await f.probe.close();const reopened=new Probe(f.filename);try{await reopened.ready.promise;assert.deepEqual(await reopened.request('query',{sql:'select value from guarded'}),[[1n]]);}finally{await reopened.close();}
  t.diagnostic(JSON.stringify({...metadata,node:process.versions.node,platform:process.platform,arch:process.arch,callbackCounts:Array.from(words),driverSelected:false}));
});

test('native authorizer gate blocks only its SQL worker and close waits for the accepted read',{timeout:30000},async t=>{
  const {probe}=await fixture(t);await probe.request('exec',{sql:'create table reading_states(zoom real);insert into reading_states values(3.0)'});
  const words=new Int32Array(new SharedArrayBuffer(7*4));await probe.request('observe',{buffer:words.buffer,gateRead:true});
  const read=probe.request('query',{sql:'select zoom from reading_states'});let stopped=false;let closing:Promise<void>|undefined;
  try{await probe.gate.promise;assert.equal(Atomics.load(words,4),1);closing=probe.close().then(()=>{stopped=true;});await setImmediate();assert.equal(stopped,false);}
  finally{Atomics.store(words,5,1);Atomics.notify(words,5);}
  assert.deepEqual(await read,[[3]]);await closing;assert.equal(stopped,true);assert.ok(Atomics.load(words,3)>0);assert.equal(Atomics.load(words,6),0);
});


test('a throwing authorizer is denied by SQLite and a fresh callback restores the same connection',{timeout:30000},async t=>{
  const {probe}=await fixture(t);await probe.request('exec',{sql:'create table reading_states(zoom real);insert into reading_states values(3.0)'});
  const words=new Int32Array(new SharedArrayBuffer(7*4));await probe.request('observe',{buffer:words.buffer,throwRead:true});
  await assert.rejects(probe.request('query',{sql:'select zoom from reading_states'}),cause=>authFailure(cause)&&cause instanceof Error&&'callbackFailed'in cause&&cause.callbackFailed===true);
  assert.ok(Atomics.load(words,3)>0);await probe.request('observe',{buffer:words.buffer});
  assert.deepEqual(await probe.request('query',{sql:'select zoom from reading_states'}),[[3]]);
});
