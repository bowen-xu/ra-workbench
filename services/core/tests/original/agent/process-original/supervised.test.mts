import {Transport} from '../../../../src/agent/process/transport.mts';
import {HeadTailBuffer} from '../../../../src/agent/process/output.mts';
// Original process/supervised/tests.rs six complete supervisor tests.
import test from 'node:test';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';import {join} from 'node:path';
import {SupervisedProcess,ProcessError,StopReason,type ProcessLimits} from '../../../../src/agent/process.mts';
import {unix,temporary,spec,timeout,bytes} from './fixture.mts';
const limits=():ProcessLimits=>({retainedBytes:1024,executionTimeout:10000,drainTimeout:2000});
const pending=()=>new Promise<void>(()=>{});
test('drains_large_binary_streams_with_bounded_storage_and_retains_exit',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'/bin/dd if=/dev/zero bs=8192 count=20 2>/dev/null; /bin/dd if=/dev/zero bs=8192 count=20 >&2 2>/dev/null; exit 7'),limits());
  input.close();const outcome=await timeout(15000,owner.finish(pending()));assert.equal(outcome.reason,StopReason.Completed);assert.equal(outcome.terminal,null);
  assert.ok(outcome.drained);assert.equal(outcome.exit?.code,7);assert.equal(outcome.error,null);
  for(const output of [outcome.stdout,outcome.stderr]){assert.deepEqual(bytes(output.head),Buffer.alloc(256));assert.deepEqual(bytes(output.tail),Buffer.alloc(256));assert.equal(output.omittedBytes,BigInt(8192*20-512));}
});
test('cancellation_kills_and_reaps_instead_of_claiming_signal_is_completion',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'exec /bin/cat'),limits());
  const outcome=await timeout(5000,owner.finish(new Promise(resolve=>setTimeout(resolve,30))));input.close();
  assert.equal(outcome.reason,StopReason.Cancelled);assert.ok(outcome.drained);assert.equal(outcome.exit?.signal,9);assert.equal(outcome.error,null);
});
test('deadline_is_not_starved_by_a_continuous_output_stream',{skip:!unix},async t=>{
  const budget={...limits(),executionTimeout:100,retainedBytes:0};
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),"while :; do printf 'output'; done"),budget);input.close();
  // Rust child-module field access; verify the actual owned producers before inspecting them.
  const transport:unknown=Reflect.get(owner,'process'),stdout:unknown=Reflect.get(owner,'stdout');
  assert.ok(transport instanceof Transport);assert.ok(stdout instanceof HeadTailBuffer);
  const first=await timeout(5000,transport.nextOutput());assert.ok(first?.kind==='pipe','expected pipe output');assert.ok(first.chunk.bytes.length>0);
  stdout.push(first.chunk.bytes);assert.ok(Reflect.set(owner,'deadline',performance.now()+100));
  const outcome=await timeout(5000,owner.finish(pending()));assert.equal(outcome.reason,StopReason.Deadline);assert.ok(outcome.drained);
  assert.ok(outcome.stdout.head.length===0&&outcome.stdout.tail.length===0);assert.ok(outcome.stdout.omittedBytes>0n);assert.ok(outcome.exit);
});
test('stdin_can_progress_while_supervisor_drains',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'exec /bin/cat'),limits());
  const [outcome]=await Promise.all([owner.finish(pending()),(async()=>{const data=Buffer.alloc(256*1024,120);let offset=0;
    while(offset<data.length)offset+=await input.write(data.subarray(offset));input.close();})()]);
  assert.ok(outcome.drained);assert.equal(outcome.reason,StopReason.Completed);assert.equal(outcome.stdout.omittedBytes,BigInt(256*1024-512));
});
test('invalid_limits_reject_before_spawn',{skip:!unix},t=>{
  const root=temporary(t),invalid={...limits(),retainedBytes:16*1024*1024+1};
  assert.throws(()=>SupervisedProcess.spawn(spec(root,'touch unexpected'),invalid),(error:unknown)=>error instanceof ProcessError&&error.kind==='Invalid');
  assert.ok(!existsSync(join(root,'unexpected')));
});
test('exhausted_drain_deadline_does_not_report_complete_reaping',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'exec /bin/cat'),{...limits(),drainTimeout:0.000001});
  const outcome=await owner.finish(Promise.resolve());input.close();assert.equal(outcome.reason,StopReason.Cancelled);assert.ok(!outcome.drained);assert.equal(outcome.exit,null);
});
