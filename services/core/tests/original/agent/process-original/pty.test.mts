// Original process/pty/tests.rs all five tests and complete until/drain/write helpers.
import test from 'node:test';import assert from 'node:assert/strict';import {mkdirSync,realpathSync,writeFileSync} from 'node:fs';import {join} from 'node:path';
import {PtyProcess,type PtyInput,ProcessError,prepareOfflineSandbox} from '../../../../src/agent/process.mts';
import {temporary,spec,unix,darwin,timeout,canceledRead,bytes} from './fixture.mts';
const size=()=>({rows:24,columns:80});
async function until(value:PtyProcess,marker:Uint8Array):Promise<Buffer>{return timeout(5000,(async()=>{const chunks:Uint8Array[]=[];for(;;){const chunk=await value.nextOutput();assert.ok(chunk,'premature terminal EOF');chunks.push(chunk);const data=Buffer.concat(chunks);if(data.includes(bytes(marker)))return data;}})());}
async function drain(value:PtyProcess):Promise<Buffer>{return timeout(5000,(async()=>{const chunks:Uint8Array[]=[];for(;;){const chunk=await value.nextOutput();if(chunk===null)return Buffer.concat(chunks);chunks.push(chunk);}})());}
async function write(input:PtyInput,data:Uint8Array){let offset=0;while(offset<data.length){const count=await input.write(data.subarray(offset));assert.ok(count>0);offset+=count;}}
test('all_stdio_are_terminal_and_resize_reaches_child',{skip:!unix},async t=>{
  const [value,input]=PtyProcess.spawn(spec(temporary(t),`test -t 0 && test -t 1 && test -t 2 || exit 9; /bin/stty -echo; /bin/stty size; printf READY; read line; /bin/stty size; printf 'got:%s' "$line"`),size());
  assert.ok((await until(value,Buffer.from('READY'))).toString().includes('24 80'));
  assert.throws(()=>value.resize({rows:0,columns:120}),(error:unknown)=>error instanceof ProcessError&&error.kind==='Invalid');
  value.resize({rows:40,columns:120});await write(input,Buffer.from('hello\n'));const rest=(await drain(value)).toString();
  assert.ok(rest.includes('40 120'));assert.ok(rest.includes('got:hello'));assert.equal(value.exit()?.code,0);
});
test('cancelled_read_can_resume_and_terminal_eof_is_explicit',{skip:!unix},async t=>{
  const [value,input]=PtyProcess.spawn(spec(temporary(t),'/bin/stty -echo; printf READY; exec /bin/cat'),size());await until(value,Buffer.from('READY'));
  await canceledRead(25,signal=>value.nextOutput(signal));await write(input,Buffer.from('copied\n'));await until(value,Buffer.from('copied'));
  await write(input,Uint8Array.from([4]));await drain(value);assert.equal(value.exit()?.code,0);input.close();
  await assert.rejects(input.write(Buffer.from('closed')),(error:unknown)=>error instanceof ProcessError&&error.kind==='Io'&&error.ioKind==='BrokenPipe');
});
test('terminal_ctrl_c_delivers_sigint_and_reaps_child',{skip:!unix},async t=>{
  const [value,input]=PtyProcess.spawn(spec(temporary(t),'/bin/stty -echo; printf READY; exec /bin/sleep 60'),size());
  await until(value,Buffer.from('READY'));await write(input,Uint8Array.from([3]));await drain(value);assert.equal(value.exit()?.signal,2);
});
test('preserves_large_combined_binary_output_and_final_status',{skip:!unix},async t=>{
  const [value,input]=PtyProcess.spawn(spec(temporary(t),'printf OUT; printf ERR >&2; /bin/dd if=/dev/zero bs=8192 count=20 2>/dev/null; printf END; exit 7'),size());
  const data=await drain(value);assert.deepEqual(data.subarray(0,6),Buffer.from('OUTERR'));assert.deepEqual(data.subarray(6,data.length-3),Buffer.alloc(8192*20));
  assert.deepEqual(data.subarray(data.length-3),Buffer.from('END'));assert.equal(value.exit()?.code,7);input.close();
});
test('offline_sandbox_retains_terminal_behavior_and_denies_reserved_files',{skip:!darwin},async t=>{
  const root=realpathSync(temporary(t)),work=join(root,'work'),reserved=join(root,'reserved');mkdirSync(work);mkdirSync(reserved);writeFileSync(join(reserved,'fixture'),'private-fixture');
  const command=spec(work,`/bin/stty -echo; printf READY; read line; if /bin/cat "$1" >/dev/null 2>/dev/null; then exit 8; fi; printf 'got:%s' "$line"`);
  command.arguments=[...command.arguments,'fixture-command',join(reserved,'fixture')];
  const [value,input]=PtyProcess.spawn(await prepareOfflineSandbox(command,{work,readOnly:[],protected:[reserved],allowSystemMetadata:false}),size());
  assert.ok(!(await until(value,Buffer.from('READY'))).toString().includes('not permitted'));
  await write(input,Buffer.from('sandboxed\n'));assert.ok((await drain(value)).toString().includes('got:sandboxed'));assert.equal(value.exit()?.code,0);
});
