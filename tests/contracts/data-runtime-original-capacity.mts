// Direct port: tests/capacity.rs. Original 768/512 KiB hard bounds and 128 KiB reserve are unchanged.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import {command,projector,open,config} from './data-runtime-original-fixture.mts';
import type {FakeProjector} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-capacity/',import.meta.url));await mkdir(root,{recursive:true});
async function directory(){return mkdtemp(path.join(root,'case-'));}
async function log(dir: string,fake: FakeProjector,hard=768*1024){const logDir=path.join(dir,'data-log');const existed=await stat(logDir).then(async info=>info.isDirectory()&&(await readdir(logDir)).length>0,()=>false);return RaftLog.open(logDir,{epoch:fake.sql.epoch,...(existed?{}:{initialize:'fresh' as const}),targetFileBytes:64*1024,purgeThresholdBytes:64*1024,rewriteThresholdBytes:64*1024,maxManagedBytes:hard,maintenanceReserveBytes:128*1024});}
async function owner(dir: string,fake: FakeProjector){return Coordinator.open(await log(dir,fake),fake,{...config(),materializeRecords:4096,reclaimAfterRecords:2,materializeBytes:1048576,maxCommandBytes:1048576,maxPendingBytes:2097152,maxPendingRecords:4096});}
function large(revision: bigint){const value=command(revision,1n);let state=0x4d595df4d0f33173n^revision;const letters='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';const output=[];
 for(let i=0;i<256*1024;i++){state=BigInt.asUintN(64,state^(state<<13n));state^=state>>7n;state=BigInt.asUintN(64,state^(state<<17n));output.push(letters[Number(state%62n)]);}value.padding=output.join('');return value;}
test('quota_rejection_is_not_accepted_does_not_poison_or_duplicate_and_preserves_large_record',async()=>{
 const dir=await directory();const fake=projector();let runtime=await owner(dir,fake);const first=large(0n);const saved=await runtime.write(first);assert.equal((await runtime.write(first)).operationId,saved.operationId);const second=large(1n);
 await assert.rejects(runtime.write(second),error=>error.code==='data_write_not_accepted'&&error.operationId===second.operation&&error.position==='2');assert.equal((await runtime.acceptedFence()).position,1n);await runtime.close(false);
 const reopened=await log(dir,fake);assert.equal((await reopened.head()).position,1n);assert.equal((await reopened.readRange(1n,1,1048576)).length,1);assert.ok(await reopened.managedBytes()+65536<=768*1024);await reopened.close();
 fake.faults.retentionSafe=true;runtime=await owner(dir,fake);assert.equal((await runtime.write(second)).position,2n);assert.equal((await runtime.write(second)).position,2n);assert.equal(fake.faults.allocations,3);await runtime.close();
});
test('query_materialization_reclaims_only_with_explicit_proof_and_repeat_reads_do_not_sync_again',async()=>{
 const dir=await directory();const fake=projector();const runtime=await owner(dir,fake);await runtime.write(large(0n));assert.equal(fake.sql.position,1n);
 await runtime.write(command(1n,1n));await runtime.write(command(2n,1n));await runtime.write(command(3n,1n));assert.equal(fake.sql.position,2n);fake.faults.retentionSafe=true;await runtime.query(async()=>undefined);const checks=fake.faults.reclaimChecks;for(let i=0;i<8;i++)await runtime.query(async()=>undefined);assert.equal(fake.faults.reclaimChecks,checks);
 const compacted=(await runtime.acceptedFence()).position;await runtime.close(false);const reopened=await log(dir,fake);const head=await reopened.head();assert.ok(head.compacted>0n&&head.compacted<=compacted);await reopened.close();
});
test('a_large_record_cannot_use_the_engine_file_slot_estimate_as_its_hard_limit',async()=>{
 const fake=projector();const original=await log(await directory(),fake,512*1024);await assert.rejects(original.append(1n,Buffer.alloc(320*1024,7),false),/data_capacity_not_accepted/);assert.equal((await original.head()).position,0n);await original.close();
});
test('materialized_sql_without_retention_proof_never_compacts_the_log',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake);await runtime.write(command(0n,1n));await runtime.query(async()=>undefined);await runtime.shutdown();await runtime.close(false);const original=await RaftLog.open(path.join(dir,'data-log'),{epoch:fake.sql.epoch});assert.equal((await original.head()).compacted,0n);assert.equal((await original.readRange(1n,1,4096)).length,1);await original.close();
});
test('failure_after_log_acceptance_retains_the_receipt_and_never_appends_it_again',async()=>{
 const dir=await directory();const fake=projector();fake.faults.reclaimFailure=true;let runtime=await owner(dir,fake);const first=large(0n);await assert.rejects(runtime.write(first),error=>error.code==='data_accepted_incomplete'&&error.operationId===first.operation&&error.position==='1');await assert.rejects(runtime.acceptedFence(),/data_recovery_required/);await runtime.close(false);
 fake.faults.reclaimFailure=false;runtime=await owner(dir,fake);const restored=await runtime.write(first);assert.ok(restored.replayed);assert.equal(restored.position,1n);assert.equal(fake.faults.allocations,1);assert.equal((await runtime.acceptedFence()).position,1n);await runtime.close();
});
