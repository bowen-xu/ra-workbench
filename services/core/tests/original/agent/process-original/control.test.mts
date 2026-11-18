// Original process/supervised/control_tests.rs four complete control-pressure tests.
import test from 'node:test';import assert from 'node:assert/strict';import {setTimeout as sleep} from 'node:timers/promises';
import {SupervisedProcess,ProcessError,StopReason,processControl,type ProcessLimits} from '../../../../src/agent/process.mts';
import {unix,temporary,spec,timeout,bytes} from './fixture.mts';
const limits=():ProcessLimits=>({retainedBytes:1024,executionTimeout:5000,drainTimeout:2000});const pending=()=>new Promise<void>(()=>{});
test('snapshots_do_not_consume_output_and_closed_owner_rejects_requests',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'printf READY; read line; printf DONE'),limits()),[control,commands]=processControl();
  const [outcome]=await timeout(8000,Promise.all([owner.finishControlled(pending(),commands),(async()=>{
    for(;;){const snapshot=await control.snapshot();assert.equal(snapshot.terminal,null);if(bytes(snapshot.stdout.head).equals(Buffer.from('READY')))break;await sleep(5);}
    assert.deepEqual(bytes((await control.snapshot()).stdout.head),Buffer.from('READY'));
    await assert.rejects(control.resize({rows:24,columns:80}),(error:unknown)=>error instanceof ProcessError&&error.kind==='Unsupported');
    await input.write(Buffer.from('\n'));input.close();})()]));
  assert.ok(outcome.drained);assert.deepEqual(bytes(outcome.stdout.head),Buffer.from('READYDONE'));
  await assert.rejects(control.snapshot(),(error:unknown)=>error instanceof ProcessError&&error.kind==='Io'&&error.ioKind==='BrokenPipe');
});
test('controlled_terminal_resize_is_visible_to_child',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawnTerminal(spec(temporary(t),'read line; /bin/stty size'),{rows:24,columns:80},limits()),[control,commands]=processControl();
  const [outcome]=await Promise.all([owner.finishControlled(pending(),commands),(async()=>{
    await assert.rejects(control.resize({rows:0,columns:80}));await control.resize({rows:40,columns:120});await input.write(Buffer.from('\n'));})()]);
  assert.ok(outcome.drained);assert.ok(outcome.terminal);assert.ok(bytes(outcome.terminal.head).toString().includes('40 120'));
});
test('control_interrupt_reaps_and_dropping_client_does_not_stop_draining',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'exec /bin/sleep 30'),limits()),[control,commands]=processControl();
  const [outcome]=await Promise.all([owner.finishControlled(pending(),commands),(async()=>{await control.interrupt();control[Symbol.dispose]();})()]);
  input.close();assert.ok(outcome.drained);assert.equal(outcome.exit?.signal,2);
});
test('snapshot_pressure_cannot_extend_execution_deadline',{skip:!unix},async t=>{
  const [owner,input]=SupervisedProcess.spawn(spec(temporary(t),'while :; do printf DATA; done'),{...limits(),executionTimeout:300,retainedBytes:16}),[control,commands]=processControl();
  const [outcome,count]=await timeout(4000,Promise.all([owner.finishControlled(pending(),commands),(async()=>{
    let count=0;for(;;){let snapshot;try{snapshot=await control.snapshot();}catch{break;}
      assert.ok(snapshot.stdout.head.length+snapshot.stdout.tail.length<=8);count++;}return count;})()]));
  input.close();assert.ok(count>0);assert.equal(outcome.reason,StopReason.Deadline);assert.ok(outcome.drained);assert.ok(outcome.stdout.omittedBytes>0n);
});
