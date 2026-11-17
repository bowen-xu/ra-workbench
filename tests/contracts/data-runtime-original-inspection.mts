// Direct port of tests/coordinator_inspection.rs; same per-owner admission scope.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import type {Accepted, ReadFence, CoordinatorConfig} from '../../packages/data-runtime/src/contracts.mts';
import {command,projector,open,config,FakeProjector} from './data-runtime-original-fixture.mts';
import type {Command,ResultValue} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-inspection/',import.meta.url));await mkdir(root,{recursive:true});
async function directory(){return mkdtemp(path.join(root,'case-'));}
class ObservedProjector extends FakeProjector {
 calls=0;
 constructor(readonly inner: FakeProjector){super(inner.sql,inner.faults);}
 override state(){this.calls++;return super.state();}
 override lookup(id: string){this.calls++;return super.lookup(id);}
 override validate(input: Command,pending: readonly Accepted<Command,ResultValue>[]){this.calls++;return super.validate(input,pending);}
 override applyBatch(records: readonly Accepted<Command,ResultValue>[]){this.calls++;return super.applyBatch(records);}
 override reclaimFence(fence: ReadFence){this.calls++;return super.reclaimFence(fence);}
}
async function observed(dir: string,fake: FakeProjector,configuration: Partial<CoordinatorConfig>=config()){
 const value=new ObservedProjector(fake);const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch,initialize:'fresh'});return {owner:await Coordinator.open(log,value,configuration),value};
}
function forbidCallbacks(fake: FakeProjector){fake.faults.state=true;fake.faults.lookup=true;fake.faults.beforeCommit=true;fake.faults.reclaimFailure=true;}
test('inspection_keeps_pending_suffix_unmaterialized_and_never_calls_any_projector_callback',async()=>{
 const dir=await directory();const fake=projector();const {owner,value}=await observed(dir,fake);await owner.write(command(0n,7n));const pendingBytes=(await owner.inspect()).pendingBytes;assert.ok(pendingBytes>0);const before=value.calls;forbidCallbacks(fake);
 for(let i=0;i<3;i++)await owner.inspectionGuard(async snapshot=>{assert.deepEqual(snapshot,{accepted:{epoch:fake.sql.epoch,position:1n},materialized:0n,pendingRecords:1,pendingBytes,blocked:false,closed:false});assert.deepEqual([fake.sql.position,fake.sql.total],[0n,0n]);assert.equal(fake.sql.receipts.size,0);assert.equal(snapshot.materialized,0n);});
 assert.equal(value.calls,before);assert.equal(fake.faults.applyCalls,0);assert.equal(fake.faults.reclaimChecks,0);await owner.close(false);
 const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch});const head=await log.head();assert.deepEqual([head.position,head.synced,head.compacted],[1n,0n,0n]);await log.close();
});
test('pending_bytes_match_retained_log_payloads_and_clear_only_after_confirmed_materialization',async()=>{
 const dir=await directory();const fake=projector();const owner=await open(dir,fake);const first={...command(0n,2n),padding:'escaped "text"\n'.repeat(17)};const second={...command(1n,3n),padding:'正文'.repeat(31)};
 await owner.write(first);await owner.write(second);const pending=await owner.inspect();assert.deepEqual([pending.accepted.position,pending.materialized],[2n,0n]);assert.ok(pending.pendingBytes>Buffer.byteLength(first.padding));await owner.write(first);assert.equal((await owner.inspect()).pendingBytes,pending.pendingBytes);await owner.close(false);
 const log=await SqliteLog.open(path.join(dir,'log.sqlite'),{epoch:fake.sql.epoch});const actual=(await log.readRange(1n,10,65536)).reduce((sum,record)=>sum+record.payload.length,0);assert.equal(pending.pendingBytes,actual);
 const reopened=await Coordinator.open(log,fake,config());assert.equal((await reopened.inspect()).pendingBytes,0);assert.equal(fake.sql.position,2n);await reopened.write(command(2n,5n));assert.ok((await reopened.inspect()).pendingBytes>0);await reopened.query(async()=>undefined);assert.equal((await reopened.inspect()).pendingBytes,0);assert.equal(fake.sql.position,3n);await reopened.close();
});
test('blocked_inspection_reports_last_confirmed_heads_without_guessing_sql_commit_outcome',async()=>{
 for(const afterCommit of [false,true]){const fake=projector();const {owner,value}=await observed(await directory(),fake,{...config(),materializeRecords:1});fake.faults.beforeCommit=!afterCommit;fake.faults.afterCommit=afterCommit;
 await assert.rejects(owner.write(command(0n,7n)),/data_accepted_incomplete/);const before=value.calls;forbidCallbacks(fake);const snapshot=await owner.inspect();assert.ok(snapshot.blocked&&!snapshot.closed);assert.ok(snapshot.pendingBytes>0);assert.deepEqual([snapshot.accepted.position,snapshot.materialized],[1n,0n]);assert.equal(fake.sql.position,BigInt(afterCommit));
 await assert.rejects(owner.write(command(1n,1n)),/data_recovery_required/);await assert.rejects(owner.query(async()=>{throw new Error('blocked inspection cannot enable query');}),/data_recovery_required/);assert.deepEqual(await owner.inspect(),snapshot);assert.equal(value.calls,before);await owner.close(false);}
});
test('inspection_preserves_explicit_admission_block_and_cannot_clear_it',async()=>{
 const fake=projector();const owner=await open(await directory(),fake);await owner.materializeGuard(async admission=>admission.block());const before=fake.faults.applyCalls;assert.ok((await owner.inspect()).blocked);
 await assert.rejects(owner.materializeGuard(async()=>undefined),/data_recovery_required/);await assert.rejects(owner.write(command(0n,1n)),/data_recovery_required/);assert.equal(fake.faults.applyCalls,before);await owner.close(false);
});
test('inspection_allows_closed_and_failed_shutdown_states_without_reopening_admission',async()=>{
 for(const failed of [false,true]){const fake=projector();const {owner,value}=await observed(await directory(),fake);await owner.write(command(0n,3n));fake.faults.beforeCommit=failed;
 if(failed)await assert.rejects(owner.shutdown());else await owner.shutdown();const before=value.calls;forbidCallbacks(fake);const snapshot=await owner.inspect();assert.ok(snapshot.closed);assert.equal(snapshot.blocked,failed);assert.equal(snapshot.pendingBytes>0,failed);assert.deepEqual([snapshot.accepted.position,snapshot.materialized],[1n,BigInt(!failed)]);
 const reason=failed?/data_recovery_required/:/data_owner_closed/;await assert.rejects(owner.write(command(1n,2n)),reason);await assert.rejects(owner.query(async()=>{throw new Error('inspection cannot reopen a closed owner');}),reason);assert.equal(value.calls,before);await owner.close(false);}
});
test('inspection_holds_admission_until_status_sql_guard_has_been_released',async()=>{
 const fake=projector();const {owner,value}=await observed(await directory(),fake);await owner.write(command(0n,1n));let entered:()=>void;let release:()=>void;const ready=new Promise<void>(resolve=>{entered=resolve;});const held=new Promise<void>(resolve=>{release=resolve;});
 let before=0;const inspecting=owner.inspectionGuard(async inspection=>{before=value.calls;assert.deepEqual([inspection.accepted.position,fake.sql.position],[1n,0n]);entered();await held;});await ready;
 let done=false;const writer=owner.write(command(1n,2n)).then(value=>{done=true;return value;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(done,false);assert.equal(value.calls,before);release();await inspecting;assert.equal((await writer).position,2n);const snapshot=await owner.inspect();assert.deepEqual([snapshot.accepted.position,snapshot.materialized],[2n,0n]);await owner.close();
});
