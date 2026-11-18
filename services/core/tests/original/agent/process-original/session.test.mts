// Original process/session/tests.rs four full owned observation/session tests.
import test from 'node:test';import assert from 'node:assert/strict';import {existsSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {setTimeout as sleep} from 'node:timers/promises';
import {ProcessSession,StopReason} from '../../../../src/agent/process.mts';import {posix,osError,isErrno} from '../../../../src/agent/process/posix.mts';
import {temporary,spec,unix,timeout,canceledRead,bytes} from './fixture.mts';
import {posix,osError,isErrno} from '../../../../src/agent/process/posix.mts';
const limits=()=>({retainedBytes:1024,executionTimeout:10000,drainTimeout:2000});
test('unattended_session_drains_and_yields_without_consuming_final_output',{skip:!unix},async t=>{
  const root=temporary(t),session=ProcessSession.spawn(spec(root,'/bin/dd if=/dev/zero bs=8192 count=32 2>/dev/null; printf yes > ready; read line; printf END; exit 7'),limits());
  await timeout(4000,(async()=>{while(!existsSync(join(root,'ready')))await sleep(5);})());
  const snapshot=await session.poll(0);assert.equal(snapshot.kind,'running');if(snapshot.kind!=='running')assert.fail('expected waiting for input');
  assert.ok(snapshot.snapshot.stdout.omittedBytes>0n);assert.equal(snapshot.snapshot.terminal,null);await assert.rejects(session.poll(61000));
  await session.write(Buffer.from('\n'));session.closeInput();const result=await session.finish();assert.equal(result.reason,StopReason.Completed);assert.ok(result.drained);assert.equal(result.exit?.code,7);
  assert.ok(bytes(result.stdout.tail).subarray(-3).equals(Buffer.from('END')));assert.equal(result.stdout.omittedBytes,BigInt(8192*32+3-512));
  assert.equal(await session.finish(),result);await assert.rejects(session.write(Buffer.from('late')));assert.equal((await session.poll(0)).kind,'finished');
});
test('cancelled_observation_keeps_session_owned_and_shutdown_is_repeatable',{skip:!unix},async t=>{
  const session=ProcessSession.spawn(spec(temporary(t),'exec /bin/cat'),limits());await canceledRead(20,signal=>session.poll(1000,signal));
  await session.write(Buffer.from('alive\n'));const result=await session.shutdown();assert.equal(result.reason,StopReason.Cancelled);assert.ok(result.drained);
  assert.equal(await session.shutdown(),result);
});
test('terminal_session_keeps_input_resize_and_output_semantics',{skip:!unix},async t=>{
  const session=ProcessSession.spawnTerminal(spec(temporary(t),`read line; /bin/stty size; printf '%s' "$line"`),{rows:24,columns:80},limits());
  await session.resize({rows:40,columns:120});await session.write(Buffer.from('hello\n'));const result=await session.finish();assert.ok(result.drained);assert.ok(result.terminal);
  const text=bytes(result.terminal.head).toString();assert.ok(text.includes('40 120'));assert.ok(text.includes('hello'));assert.equal(result.stdout.head.length,0);
});
test('dropping_session_requests_cleanup_without_aborting_reaping',{skip:!unix},async t=>{
  const root=temporary(t),session=ProcessSession.spawn(spec(root,'echo $$ > pid; exec /bin/sleep 30'),limits());
  const pid=await timeout(4000,(async()=>{for(;;){try{const value=Number(readFileSync(join(root,'pid'),'utf8').trim());if(Number.isInteger(value))return value;}catch{}await sleep(5);}})());
  session[Symbol.dispose]();await timeout(4000,(async()=>{for(;;){if(posix().kill(pid,0)<0){const error=osError();if(isErrno(error,'ESRCH'))return;assert.fail(`unexpected process probe: ${error}`);}await sleep(5);}})());
});
