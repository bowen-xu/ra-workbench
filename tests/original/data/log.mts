/** Remaining original log tests; physical-bindings-node must supply real WAL/VFS
 * and the archived envelope reference adapter before these can execute. */
import assert from 'node:assert/strict';import {test,type TestContext}from'node:test';
import{mkdir,mkdtemp,rm}from'node:fs/promises';import{fileURLToPath}from'node:url';import path from'node:path';
import{LogConfig}from'../../../packages/data-runtime/src/config.mts';import{LogError}from'../../../packages/data-runtime/src/error.mts';
import{LogIoCounters}from'../../../packages/data-runtime/src/io-counters.mts';
import{FileSystemProbe}from'./log-fault-fixture.mts';
import type{OriginalPhysicalBindings}from'./physical-types.mts';
import{originalPhysicalBindings}from'./physical-bindings-node.mts';
const backend:OriginalPhysicalBindings=originalPhysicalBindings;
const bytes=(text:string):Uint8Array=>new TextEncoder().encode(text);
async function tempdir(t:TestContext):Promise<string>{const root=fileURLToPath(new URL('../../../.tmp/stages-3/original-data/log/',import.meta.url));await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'case-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
const kind=(...kinds:readonly string[])=>(error:unknown):boolean=>error instanceof LogError&&kinds.includes(error.kind);

test('protobuf_envelope_is_versioned_and_unknown_schema_poisoning_prevents_reuse',async t=>{
 const dir=await tempdir(t);await using log=await backend.open(dir,null);
 await log.append(1n,Uint8Array.of(0,255,0,17),false);
 const envelope=await backend.readEnvelope(log,1n,1n);
 const encoded=await backend.encodeOriginalProtobuf(envelope);
 assert.deepEqual(await backend.decodeOriginalProtobuf(encoded),envelope);
 const changed={...envelope,schemaVersion:envelope.schemaVersion+1};
 await backend.writeEnvelope(log,1n,changed,false);
 await assert.rejects(log.readRange(1n,1,100),kind('Corrupt'));
 await assert.rejects(log.head(),kind('Poisoned'));
 await assert.rejects(log.append(2n,bytes('must not write'),false),kind('Poisoned'));
});
test('device_barrier_writes_a_nonempty_watermark_and_reaches_the_native_sync_handle',async t=>{
 const dir=await tempdir(t),probe=new FileSystemProbe();let log=await backend.openWithFileSystem(LogConfig.desktop(dir),null,probe);
 await log.append(1n,bytes('first'),false);await log.append(2n,bytes('second'),false);
 const syncs=probe.state.syncs,writes=probe.state.writes,writtenBytes=probe.state.bytes,io=log.ioCounters(),before=io.snapshot();
 assert.equal(await log.sync(),2n);assert.ok(probe.state.syncs>syncs);assert.ok(probe.state.writes>writes);assert.ok(probe.state.bytes>writtenBytes);
 const after=io.snapshot();assert.ok(after.syncCalls>before.syncCalls);assert.ok(after.writeCalls>before.writeCalls&&after.writeBytes>before.writeBytes);
 assert.equal(after.syncCalls,probe.state.syncs);assert.equal(after.writeCalls,probe.state.writes);assert.equal(after.writeBytes,probe.state.bytes);
 assert.deepEqual([after.writeErrors,after.syncErrors],[0n,0n]);const synced=probe.state.syncs,written=probe.state.writes;
 assert.equal(await log.sync(),2n);assert.equal(probe.state.syncs,synced);assert.equal(probe.state.writes,written);
 assert.deepEqual(io.snapshot(),after,'an already-synced barrier does no delegate I/O');assert.equal((await log.head()).position,2n);assert.equal((await log.readRange(1n,10,100)).length,2);
 await log.close();log=await backend.open(dir,null);assert.equal((await log.head()).synced,2n);await log.close();
});
test('capacity_preflight_rejects_before_any_engine_write_or_sync',async t=>{
 const dir=await tempdir(t),probe=new FileSystemProbe(),config=new LogConfig(dir,64n*1024n,64n*1024n,64n*1024n,512n*1024n,128n*1024n);
 await using log=await backend.openWithFileSystem(config,null,probe);const writes=probe.state.writes,syncs=probe.state.syncs;
 await assert.rejects(log.append(1n,new Uint8Array(320*1024).fill(1),true),kind('CapacityNotAccepted'));
 assert.equal(probe.state.writes,writes);assert.equal(probe.state.syncs,syncs);assert.equal((await log.head()).position,0n);await log.append(1n,bytes('smaller retry'),false);
});
test('engine_write_errors_and_panics_poison_the_instance_until_reopen',async t=>{
 for(const mode of[1,2,3,4]){
  const dir=await tempdir(t),probe=new FileSystemProbe();let log=await backend.openWithFileSystem(LogConfig.desktop(dir),null,probe);
  await log.append(1n,bytes('confirmed first'),false);const io=log.ioCounters(),before=io.snapshot();probe.state.mode=mode;
  await assert.rejects(log.append(2n,bytes('uncertain second'),mode>=3),kind('Engine','EnginePanic'));
  await assert.rejects(log.head(),kind('Poisoned'));await assert.rejects(log.append(3n,bytes('must not write'),false),kind('Poisoned'));
  await assert.rejects(log.readRange(1n,1,100),kind('Poisoned'));await assert.rejects(log.sync(),kind('Poisoned'));
  await assert.rejects(log.compactPrefix(1n,false),kind('Poisoned'));await assert.rejects(log.purge(),kind('Poisoned'));
  const after=io.snapshot();if(mode<=2){assert.ok(after.writeCalls>before.writeCalls);assert.equal(after.writeBytes,before.writeBytes);assert.equal(after.writeErrors-before.writeErrors,mode===1?1n:0n);}
  else{assert.ok(after.syncCalls>before.syncCalls);assert.equal(after.syncErrors-before.syncErrors,mode===3?1n:0n);}
  probe.state.mode=0;await log.close();
  // A sync panic can append the second batch: reopening reconciles actual facts.
  log=await backend.open(dir,null);const records=await log.readRange(1n,2,100);assert.deepEqual(records[0].payload,bytes('confirmed first'));
  const next=(await log.head()).position+1n;await log.append(next,bytes('after reconciliation'),false);await log.close();
 }
});
test('failed_compaction_is_not_reported_as_a_successful_prefix_reclaim',async t=>{
 const dir=await tempdir(t),probe=new FileSystemProbe();let log=await backend.openWithFileSystem(LogConfig.desktop(dir),null,probe);
 await log.append(1n,bytes('retain'),false);probe.state.mode=1;await assert.rejects(log.compactPrefix(1n,false));await assert.rejects(log.head(),kind('Poisoned'));
 probe.state.mode=0;await log.close();log=await backend.open(dir,null);assert.equal((await log.head()).compacted,0n);assert.deepEqual((await log.readRange(1n,1,100))[0].payload,bytes('retain'));await log.close();
});
test('observers_cover_initialization_and_close_without_mixing_independent_log_owners',async t=>{
 const firstDir=await tempdir(t),secondDir=await tempdir(t),first=new LogIoCounters(),second=new LogIoCounters();
 assert.deepEqual(first.snapshot(),new LogIoCounters().snapshot());let a=await backend.openWithIo(LogConfig.desktop(firstDir),null,first);
 const b=await backend.openWithIo(LogConfig.desktop(secondDir),null,second),initialized=first.snapshot();
 assert.ok(initialized.writeCalls>0n&&initialized.writeBytes>0n&&initialized.syncCalls>0n);assert.deepEqual(a.ioCounters().snapshot(),initialized);
 const untouched=second.snapshot();await a.append(1n,bytes('process accepted'),false);assert.ok(first.snapshot().writeBytes>initialized.writeBytes);assert.equal(first.snapshot().syncCalls,initialized.syncCalls);
 await a.sync();const beforeClose=first.snapshot();assert.ok(beforeClose.syncCalls>initialized.syncCalls);const epoch=(await a.head()).epoch;await a.close();
 const closed=first.snapshot();assert.ok(closed.writeCalls>=beforeClose.writeCalls&&closed.syncCalls>=beforeClose.syncCalls);assert.deepEqual(second.snapshot(),untouched);await b.close();
 const recovery=new LogIoCounters();a=await backend.openWithIo(LogConfig.desktop(firstDir),epoch,recovery);
 assert.deepEqual((await a.readRange(1n,1,1024))[0].payload,bytes('process accepted'));await a.append(2n,bytes('recovered owner'),true);
 assert.ok(recovery.snapshot().writeBytes>0n&&recovery.snapshot().syncCalls>0n);await a.close();assert.deepEqual(first.snapshot(),closed);
});
