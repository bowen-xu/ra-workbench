import {pipeProcessId} from '../cfg-test-original/process-id-sources.mts';
// Original process/pipe/tests.rs seven complete byte/process-group lifecycle tests.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,existsSync} from 'node:fs';import {join} from 'node:path';import {setTimeout as sleep} from 'node:timers/promises';
import {PipeProcess,ProcessError,OutputStream} from '../../../../src/agent/process.mts';
import {posix} from '../../../../src/agent/process/posix.mts';
import {temporary,spec,unix,timeout,canceledRead,bytes} from './fixture.mts';
async function drain(value:PipeProcess):Promise<readonly[Buffer,Buffer]> {
  return timeout(15000,(async()=>{const stdout:Uint8Array[]=[],stderr:Uint8Array[]=[];
    for(;;){const chunk=await value.nextOutput();if(chunk===null)break;assert.ok(chunk.bytes.length<=8192);
      (chunk.stream===OutputStream.Stdout?stdout:stderr).push(chunk.bytes);}return [Buffer.concat(stdout),Buffer.concat(stderr)] as const;})());
}
test('captures_both_byte_streams_and_exit_after_the_complete_tail',{skip:!unix},async t=>{
  const [value,input]=PipeProcess.spawn(spec(temporary(t),'/bin/dd if=/dev/zero bs=8192 count=20 2>/dev/null; /bin/dd if=/dev/zero bs=8192 count=20 >&2 2>/dev/null; exit 7','agent-process-test'));
  input.close();const [stdout,stderr]=await drain(value);assert.deepEqual(stdout,Buffer.alloc(8192*20));assert.deepEqual(stderr,Buffer.alloc(8192*20));
  assert.deepEqual(value.exit(),{code:7,signal:null});assert.equal(await value.nextOutput(),null);
});
test('stdin_and_output_can_progress_together_without_dropped_read_futures',{skip:!unix},async t=>{
  const [value,input]=PipeProcess.spawn(spec(temporary(t),'exec /bin/cat','agent-process-test'));
  await canceledRead(25,signal=>value.nextOutput(signal));assert.equal(value.exit(),null);const data=Buffer.alloc(256*1024,120);
  const [output]=await Promise.all([drain(value),(async()=>{let offset=0;while(offset<data.length){const count=await input.write(data.subarray(offset));assert.ok(count>0);offset+=count;}
    input.close();await assert.rejects(input.write(Buffer.from('after EOF')),(error:unknown)=>error instanceof ProcessError&&error.kind==='Io'&&error.ioKind==='BrokenPipe');})()]);
  assert.deepEqual(output[0],data);assert.equal(output[1].length,0);assert.equal(value.exit()?.code,0);
});
test('explicit_environment_and_directory_do_not_inherit_cargo_environment',{skip:!unix},async t=>{
  const root=temporary(t),command=spec(root,'test -z "${CARGO_MANIFEST_DIR+x}" && test "$AGENT_TRANSPORT_TEST" = present && test -f marker && printf passed','agent-process-test');
  writeFileSync(join(root,'marker'),'fixture');command.environment=new Map([['AGENT_TRANSPORT_TEST','present']]);
  const [value,input]=PipeProcess.spawn(command);input.close();assert.deepEqual((await drain(value))[0],Buffer.from('passed'));assert.equal(value.exit()?.code,0);
});
test('interrupt_delivers_sigint_and_termination_retains_signal_status',{skip:!unix},async t=>{
  const root=temporary(t);let [value,input]=PipeProcess.spawn(spec(root,"trap 'printf interrupted; exit 7' INT; printf ready; while :; do /bin/sleep 1; done",'agent-process-test'));
  input.close();const first=await timeout(5000,value.nextOutput());assert.ok(first);assert.deepEqual(bytes(first.bytes),Buffer.from('ready'));
  value.interrupt();assert.deepEqual((await drain(value))[0],Buffer.from('interrupted'));assert.equal(value.exit()?.code,7);
  [value,input]=PipeProcess.spawn(spec(root,'exec /bin/sleep 60','agent-process-test'));input.close();value.terminate();await drain(value);
  assert.deepEqual(value.exit(),{code:null,signal:9});value.terminate();
});
test('owner_drop_and_root_exit_do_not_leave_group_descendants_running',{skip:!unix},async t=>{
  const root=temporary(t);for(const dropOwner of [true,false]) {
    const marker=join(root,dropOwner?'drop-leak':'exit-leak'),script=dropOwner?'(/bin/sleep 0.3; printf leaked > "$1") & printf ready; wait':'(/bin/sleep 0.3; printf leaked > "$1") & printf ready; exit 0';
    const command=spec(root,script,'agent-process-test');command.arguments=[...command.arguments,marker];const [value,input]=PipeProcess.spawn(command);input.close();
    if(dropOwner){const output=await timeout(5000,value.nextOutput());assert.ok(output);assert.deepEqual(bytes(output.bytes),Buffer.from('ready'));value[Symbol.dispose]();}
    else {assert.deepEqual((await drain(value))[0],Buffer.from('ready'));assert.equal(value.exit()?.code,0);}
    await sleep(500);assert.ok(!existsSync(marker),'command descendant escaped lifecycle cleanup');
  }
});
test('spawn_failures_are_typed_and_do_not_echo_command_arguments',{skip:!unix},t=>{
  const root=temporary(t);let command=spec(root,'do not echo this argument','agent-process-test');command.program='relative-program';
  assert.throws(()=>PipeProcess.spawn(command),(error:unknown)=>error instanceof ProcessError&&error.kind==='Invalid');
  command=spec(root,'do not echo this argument','agent-process-test');command.program=join(root,'missing-program');
  assert.throws(()=>PipeProcess.spawn(command),(error:unknown)=>{assert.ok(error instanceof ProcessError);assert.equal(error.kind,'Io');assert.equal(error.ioKind,'NotFound');assert.ok(!String(error).includes('argument'));return true;});
});
test('pipe_command_has_an_independent_session_and_process_group',{skip:!unix},async t=>{
  const [value,input]=PipeProcess.spawn(spec(temporary(t),`printf '%s' "$$"; exec /bin/sleep 60`,'agent-process-test'));input.close();
  const output=await timeout(5000,value.nextOutput());assert.ok(output);const pid=Number(bytes(output.bytes).toString()),lib=posix().library;
  assert.equal(pipeProcessId(value),pid);assert.equal(lib.func('int getsid(int pid)')(pid),pid);assert.equal(lib.func('int getpgid(int pid)')(pid),pid);
  assert.notEqual(lib.func('int getsid(int pid)')(0),pid);value.terminate();await drain(value);
});
