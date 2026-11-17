// Direct port: src/coordinator_inspection/tests.rs. Original panic poison remains a required assertion.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {command,projector,open} from './data-runtime-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-inspection-mutex/',import.meta.url));await mkdir(root,{recursive:true});
async function owner(){const fake=projector();return {fake,runtime:await open(await mkdtemp(path.join(root,'case-')),fake)};}
test('inspection_uses_the_exact_existing_admission_mutex',async()=>{
 const {fake,runtime}=await owner();let entered:()=>void;let release:()=>void;const ready=new Promise<void>(resolve=>{entered=resolve;});const held=new Promise<void>(resolve=>{release=resolve;});const inspect=runtime.inspectionGuard(async guard=>{assert.equal(guard.accepted.epoch,fake.sql.epoch);assert.equal(guard.accepted.position,0n);entered();await held;assert.equal(guard.accepted.position,0n);});await ready;
 let done=false;const waiting=runtime.write(command(0n,1n)).then(receipt=>{done=true;return receipt;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(done,false);assert.equal(fake.faults.allocations,0);release();await inspect;assert.equal((await waiting).position,1n);await runtime.close(false);
});
test('poison_is_recovery_required_for_inspection_without_bypassing_or_clearing_it',async()=>{
 const {runtime}=await owner();try {
  await assert.rejects(runtime.inspectionGuard(async()=>{throw new Error('synthetic status reader panic');}));
  await assert.rejects(runtime.inspect(),/data_recovery_required/);await assert.rejects(runtime.write(command(0n,1n)),/data_recovery_required/);await assert.rejects(runtime.query(async()=>{throw new Error('poisoned owner cannot query');}),/data_recovery_required/);
 } finally {await runtime.close(false);}
});
