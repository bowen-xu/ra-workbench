// Original process/supervised/terminal_tests.rs four complete terminal tests.
import test from 'node:test';import assert from 'node:assert/strict';
import {SupervisedProcess,StopReason,type ProcessLimits} from '../../../../src/agent/process.mts';
import {unix,temporary,spec,timeout,bytes} from './fixture.mts';
const size=()=>({rows:24,columns:80}),limits=():ProcessLimits=>({retainedBytes:1024,executionTimeout:10000,drainTimeout:2000});const pending=()=>new Promise<void>(()=>{});
test('terminal_uses_whole_budget_and_preserves_head_tail_omission_and_exit',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawnTerminal(spec(temporary(t),'printf HEAD; /bin/dd if=/dev/zero bs=8192 count=20 2>/dev/null; printf TAIL >&2; exit 7'),size(),limits());
  const result=await timeout(15000,owner.finish(pending()));input.close();assert.equal(result.reason,StopReason.Completed);assert.ok(result.drained);assert.equal(result.exit?.code,7);
  const output=result.terminal;assert.ok(output);assert.equal(output.head.length,512);assert.equal(output.tail.length,512);
  assert.deepEqual(bytes(output.head.subarray(0,4)),Buffer.from('HEAD'));assert.deepEqual(bytes(output.tail.subarray(508)),Buffer.from('TAIL'));
  assert.equal(output.omittedBytes,BigInt(8192*20+8-1024));
  for(const pipe of [result.stdout,result.stderr]){assert.ok(pipe.head.length===0&&pipe.tail.length===0);assert.equal(pipe.omittedBytes,0n);}
});
test('terminal_cancellation_reaps_even_when_input_handle_remains_open',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawnTerminal(spec(temporary(t),'exec /bin/cat'),size(),limits());
  const result=await timeout(5000,owner.finish(new Promise(resolve=>setTimeout(resolve,50))));input.close();
  assert.equal(result.reason,StopReason.Cancelled);assert.ok(result.drained);assert.equal(result.exit?.signal,9);assert.ok(result.terminal);
});
test('continuous_terminal_output_cannot_starve_deadline_or_exceed_storage',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawnTerminal(spec(temporary(t),'while :; do printf data; done'),size(),{...limits(),retainedBytes:1,executionTimeout:300});
  const result=await timeout(5000,owner.finish(pending()));input.close();assert.equal(result.reason,StopReason.Deadline);assert.ok(result.drained);
  const output=result.terminal;assert.ok(output);assert.equal(output.head.length+output.tail.length,1);assert.ok(output.omittedBytes>0n);
});
test('terminal_input_and_eof_work_while_supervisor_collects_output',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawnTerminal(spec(temporary(t),`read line; printf 'received:%s' "$line"`),size(),limits());
  const [result]=await Promise.all([owner.finish(pending()),(async()=>{const data=Buffer.from('hello\n');let offset=0;while(offset<data.length)offset+=await input.write(data.subarray(offset));})()]);
  assert.ok(result.drained);assert.equal(result.reason,StopReason.Completed);const output=result.terminal;assert.ok(output);
  assert.ok(Buffer.concat([bytes(output.head),bytes(output.tail)]).toString().includes('received:hello'));
});
