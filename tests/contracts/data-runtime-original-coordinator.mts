// Direct port of tests/coordinator.rs. Logical values retain original u64/i64 integers.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CodecCounters} from '../../packages/data-runtime/src/codec-counters.mts';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import {commandFingerprint} from '../../packages/data-runtime/src/codec.mts';
import {command,projector,open,config,failure} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-coordinator/',import.meta.url));await mkdir(root,{recursive:true});
async function directory(){return mkdtemp(path.join(root,'case-'));}
test('codec_observer_counts_actual_write_replay_and_cold_decode_without_owning_the_log',async()=>{
 const dir=await directory();const fake=projector();const input=command(0n,3n);const inputBytes=BigInt(commandFingerprint(input).bytes.length);const counters=new CodecCounters();
 const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch,initialize:'fresh'});const runtime=await Coordinator.openObserved(log,fake,config(),counters);
 assert.deepEqual(counters.snapshot(),new CodecCounters().snapshot());await runtime.write(input);const first=counters.snapshot();
 assert.deepEqual([first.commandEncodes,first.commandEncodedBytes],[2n,inputBytes*2n]);assert.deepEqual([first.commandRoundTrips,first.commandRoundTripBytes],[1n,inputBytes]);
 assert.deepEqual([first.recordEncodes,first.recordDecodes],[1n,1n]);assert.equal(first.recordEncodedBytes,first.recordDecodedBytes);assert.deepEqual([first.fingerprints,first.fingerprintBytes],[2n,inputBytes*2n]);
 await runtime.write(input);const replay=counters.snapshot();assert.equal(replay.commandEncodes,3n);assert.equal(replay.commandRoundTrips,2n);assert.equal(replay.recordEncodes,1n);assert.equal(replay.recordDecodes,1n);assert.equal(replay.fingerprints,3n);await runtime.close(false);
 const cold=new CodecCounters();const reopened=await Coordinator.openObserved(await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch}),fake,config(),cold);const recovered=cold.snapshot();
 assert.deepEqual([recovered.recordDecodes,recovered.recordDecodedBytes],[1n,first.recordEncodedBytes]);assert.deepEqual([recovered.commandEncodes,recovered.fingerprints],[1n,1n]);assert.deepEqual([recovered.commandRoundTrips,recovered.recordEncodes],[0n,0n]);assert.deepEqual(counters.snapshot(),replay);await reopened.close();
});
test('automatic_is_durable_before_sql_and_reopen_preserves_frozen_id_and_receipt',async()=>{
 const dir=await directory();const fake=projector();const first=command(0n,3n);const runtime=await open(dir,fake);const receipt=await runtime.write(first);
 assert.equal(receipt.materialized,false);assert.equal(fake.sql.position,0n);const duplicate=await runtime.write(first);assert.equal(duplicate.replayed,true);assert.deepEqual(duplicate.result,receipt.result);assert.equal(duplicate.position,1n);await runtime.close(false);
 const restored=await open(dir,fake);assert.equal(fake.sql.position,1n);const replayed=await restored.write(first);assert.ok(replayed.materialized&&replayed.replayed);assert.equal(replayed.result.allocated_id,receipt.result.allocated_id);assert.equal(fake.faults.allocations,1);await restored.close();
});
test('thresholds_and_immediate_materialize_whole_prefix_without_changing_durability_mode',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake,{...config(),materializeRecords:2});await runtime.write(command(0n,1n));assert.equal(fake.sql.position,0n);
 await runtime.write(command(1n,2n));assert.equal(fake.sql.position,2n);assert.equal(fake.faults.applyCalls,1);await runtime.write(command(2n,3n));const last=await runtime.write(command(3n,4n),{mode:'immediate',durability:'device'});
 assert.ok(last.materialized);assert.equal(fake.sql.total,10n);await runtime.close(false);const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch});assert.equal((await log.head()).synced,4n);await log.close();
});
test('pending_and_sql_dedup_reject_changed_payload_and_cas_rejection_does_not_poison',async()=>{
 const fake=projector();const runtime=await open(await directory(),fake);const first=command(0n,1n);await runtime.write(first);const changed={...first,delta:9n};
 await assert.rejects(runtime.write(changed),/data_operation_conflict/);await assert.rejects(runtime.write(command(0n,2n)));await runtime.write(command(1n,2n));await runtime.materialize(await runtime.acceptedFence());
 await assert.rejects(runtime.write(changed),/data_operation_conflict/);assert.equal((await runtime.write(first)).position,1n);assert.equal((await runtime.write(command(2n,4n))).position,3n);await runtime.close();
});
test('fixed_fence_and_legacy_sql_transaction_exclude_concurrent_admission',async()=>{
 const fake=projector();const runtime=await open(await directory(),fake);await runtime.write(command(0n,1n));let release:()=>void;let entered:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});const ready=new Promise<void>(resolve=>{entered=resolve;});const guarded=runtime.materializeGuard(async guard=>{assert.equal(guard.fence().position,1n);entered();await held;fake.sql.external=1n;});
 await ready;let done=false;const next=command(1n,2n);next.expected_external=1n;const worker=runtime.write(next).then(value=>{done=true;return value;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(done,false);release();await guarded;
 assert.equal((await worker).position,2n);const snapshot=await runtime.query(async()=>fake.sql.total);assert.deepEqual([snapshot.fence.position,snapshot.value],[2n,3n]);await runtime.close();
});
test('legacy_receipt_has_a_visibility_fence_without_occupying_a_log_position',async()=>{
 const fake=projector();const old=command(0n,7n);const result={revision:9n,total:99n,allocated_id:randomUUID()};fake.sql.legacy.set(old.operation,[structuredClone(old),result]);
 const runtime=await open(await directory(),fake);const receipt=await runtime.write(old);assert.ok(receipt.legacy&&receipt.replayed&&receipt.materialized);assert.deepEqual([receipt.position,(await runtime.acceptedFence()).position],[0n,0n]);assert.deepEqual(receipt.result,result);assert.equal((await runtime.write(command(0n,1n))).position,1n);await runtime.close();
});
test('query_failure_blocks_further_writes_until_the_owner_is_reopened',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake);await runtime.write(command(0n,1n));await assert.rejects(runtime.query(async()=>{throw failure('query_failed');}));await assert.rejects(runtime.write(command(1n,1n)),/data_recovery_required/);await runtime.close(false);
 const restored=await open(dir,fake);assert.equal((await restored.write(command(1n,1n))).position,2n);await restored.close();
});
test('panicking_query_poison_cannot_be_cleared_to_resume_admission_in_place',async()=>{
 const fake=projector();const runtime=await open(await directory(),fake);await assert.rejects(runtime.query(async()=>{throw failure('synthetic projector panic');}));await assert.rejects(runtime.write(command(0n,1n)),/data_recovery_required/);await runtime.close(false);
});
test('compaction_requires_materialized_durable_and_retention_safe_prefixes',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake);await runtime.write(command(0n,1n));const permission={epoch:fake.sql.epoch,position:1n,sqlDurablePosition:0n,retentionSafePosition:1n};
 await assert.rejects(runtime.compactPrefix(permission));await runtime.materialize(await runtime.acceptedFence());await assert.rejects(runtime.compactPrefix(permission));permission.sqlDurablePosition=1n;await runtime.compactPrefix(permission);await runtime.purge();await runtime.close(false);
 const restored=await open(dir,fake);assert.equal((await restored.write(command(1n,1n))).position,2n);await restored.close();
});
test('pending_pressure_materializes_before_accepting_and_shutdown_rejects_new_writes',async()=>{
 const fake=projector();const runtime=await open(await directory(),fake,{materializeRecords:100,materializeBytes:1900,maxPendingRecords:100,maxPendingBytes:2000,maxCommandBytes:1000,replayBatchRecords:100,reclaimAfterRecords:100});
 const oversized={...command(0n,1n),padding:'x'.repeat(1200)};await assert.rejects(runtime.write(oversized),/data_pending_limit/);
 for(let revision=0n;revision<2n;revision++)await runtime.write({...command(revision,1n),padding:'x'.repeat(700)});
 assert.equal(fake.sql.position,1n);assert.equal((await runtime.shutdown()).position,2n);assert.equal(fake.sql.position,2n);await assert.rejects(runtime.write(command(2n,1n)),/data_owner_closed/);assert.equal((await runtime.shutdown()).position,2n);await runtime.close();
});
