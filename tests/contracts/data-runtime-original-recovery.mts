// Original refs: tests/coordinator_recovery.rs; tests/coordinator_transfer.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {DataRuntimeError} from '../../packages/data-runtime/src/contracts.mts';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import {command,projector,open,config} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-recovery/',import.meta.url));await mkdir(root,{recursive:true});
async function directory(){return mkdtemp(path.join(root,'case-'));}
test('failed_sql_transaction_keeps_log_and_blocks_admission_then_replays_once',async()=>{
 for(const afterCommit of [false,true]){const dir=await directory();const fake=projector();fake.faults.beforeCommit=!afterCommit;fake.faults.afterCommit=afterCommit;
 const runtime=await open(dir,fake,{...config(),materializeRecords:1});const first=command(0n,5n);await assert.rejects(runtime.write(first),error=>error instanceof DataRuntimeError&&error.code==='data_accepted_incomplete'&&error.operationId===first.operation&&error.position==='1');
 await assert.rejects(runtime.write(command(1n,5n)),/data_recovery_required/);assert.equal(fake.sql.position,BigInt(afterCommit));await runtime.close(false);fake.faults.beforeCommit=false;fake.faults.afterCommit=false;
 const restored=await open(dir,fake);const receipt=await restored.write(first);assert.ok(receipt.replayed&&receipt.materialized);assert.deepEqual([receipt.position,receipt.result.total],[1n,5n]);assert.equal(fake.sql.revision,1n);assert.equal(fake.faults.allocations,1);assert.equal(fake.faults.applyCalls,afterCommit?1:2);await restored.close();}
});
test('unknown_record_codec_does_not_skip_forward_or_apply_later_records',async()=>{
 const dir=await directory();const fake=projector();const filename=path.join(dir,'log.sqlite');const log=await SqliteLog.open(filename,{epoch:fake.sql.epoch,initialize:'fresh'});
 const value={epoch:fake.sql.epoch,position:1n,operation_id:randomUUID(),fingerprint:Array<bigint>(32).fill(0n),command:{...command(0n,1n)},result:{revision:1n,total:1n,allocated_id:randomUUID()}};
 await log.append(1n,Buffer.from(encodeJsonValue({schema_version:99n,record:value})),false);await log.append(2n,Buffer.from('not a valid record either'),false);
 await assert.rejects(Coordinator.open(log,fake,config()),error=>error instanceof DataRuntimeError&&error.code==='data_corrupt_record'&&error.position==='1');assert.equal(fake.sql.position,0n);assert.equal(fake.faults.applyCalls,0);
 const reopened=await SqliteLog.open(filename,{epoch:fake.sql.epoch});assert.equal((await reopened.readRange(1n,8,65536)).length,2);await reopened.close();
});
test('recorded_cas_mismatch_in_recovery_retains_suffix_and_does_not_reallocate',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake);await runtime.write(command(0n,1n));await runtime.close(false);fake.sql.revision=5n;
 await assert.rejects(open(dir,fake),/data_projection_failed.*apply_batch/);assert.equal(fake.sql.position,0n);assert.equal(fake.faults.allocations,1);
});
test('wrong_epoch_or_missing_sql_prefix_fails_before_admission',async()=>{
 const dir=await directory();const epoch=randomUUID();const filename=path.join(dir,'log.sqlite');let log=await SqliteLog.open(filename,{epoch,initialize:'fresh'});
 await assert.rejects(Coordinator.open(log,projector(),config()),/data_epoch_mismatch/);const fake=projector(epoch);fake.sql.position=1n;log=await SqliteLog.open(filename,{epoch});await assert.rejects(Coordinator.open(log,fake,config()),/data_invalid_pairing/);
});
test('bounded_recovery_pages_do_not_depend_on_reexecuting_admission_validation',async()=>{
 const dir=await directory();const fake=projector();const runtime=await open(dir,fake);for(let revision=0n;revision<7n;revision++)await runtime.write(command(revision,1n));assert.equal(fake.sql.position,0n);await runtime.close(false);
 const restored=await open(dir,fake,{...config(),replayBatchRecords:2});assert.equal(fake.faults.applyCalls,4);assert.equal(fake.sql.position,7n);assert.equal(fake.faults.allocations,7);assert.equal((await restored.acceptedFence()).position,7n);await restored.close();
});
test('consuming_shutdown_drains_and_transfers_the_same_locked_engine',async()=>{
 const dir=await directory();const fake=projector();const operation=command(0n,7n);const owner=await open(dir,fake);const accepted=await owner.write(operation);assert.equal(fake.sql.position,0n);
 const parts=await owner.shutdownIntoParts();assert.equal(fake.sql.position,1n);const head=await parts.log.head();assert.equal(head.position,1n);assert.equal(head.synced,1n);
 await assert.rejects(SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:head.epoch}));const reopened=await Coordinator.open(parts.log,parts.projector,config());const replayed=await reopened.write(operation);
 assert.ok(replayed.replayed);assert.equal(replayed.position,accepted.position);assert.deepEqual(replayed.result,accepted.result);assert.equal(fake.faults.allocations,1);await reopened.close();
});
test('failed_consumption_returns_no_parts_and_preserves_the_accepted_suffix',async()=>{
 const dir=await directory();const fake=projector();const operation=command(0n,7n);const owner=await open(dir,fake);const accepted=await owner.write(operation);fake.faults.beforeCommit=true;
 await assert.rejects(owner.shutdownIntoParts(),/data_projection_failed.*apply_batch/);assert.equal(fake.sql.position,0n);await owner.close(false);fake.faults.beforeCommit=false;
 const reopened=await open(dir,fake);const replayed=await reopened.write(operation);assert.ok(replayed.replayed);assert.deepEqual(replayed.result,accepted.result);assert.equal(replayed.position,1n);assert.equal(fake.faults.allocations,1);await reopened.close();
});
