// Original owner/macos_tests/fixture.rs and pipe/pending_group_tests.rs owned-child helpers.
// POSIX calls stay on the existing process physical owner. WNOWAIT/siginfo/blocking bindings are deferred.
import assert from 'node:assert/strict';import {constants,openSync,closeSync} from 'node:fs';import {setTimeout as sleep} from 'node:timers/promises';
import {PipeInput,ProcessError,ProcessIoOperation,type ProcessExit} from '../../../../src/agent/process.mts';
import {OwnedChild} from '../../../../src/agent/process/owner.mts';
import {posix,pipe,nonBlocking,readFd,closeFd,statusChecked,checked,osError} from '../../../../src/agent/process/posix.mts';
import {timeout} from './fixture.mts';
export const WAIT=8000;
export interface FixtureChild {child:OwnedChild;input:PipeInput|null;stdout:number;stderr:number|null;pid:number}
export async function spawn(group:number,keepStreams=false):Promise<FixtureChild> {
  const ffi=posix(),[inputRead,inputWrite]=pipe(),[outputRead,outputWrite]=pipe();
  const errors=keepStreams?pipe():null,discard=errors===null?openSync('/dev/null',constants.O_WRONLY):null;
  const actions=Buffer.alloc(1024),attributes=Buffer.alloc(1024),pid=new Int32Array(1);
  statusChecked(ffi.actionsInit(actions));statusChecked(ffi.attrInit(attributes));
  try {
    for(const [source,dest] of [[inputRead,0],[outputWrite,1],[errors?.[1]??discard!,2]])statusChecked(ffi.dup2(actions,source!,dest!));
    statusChecked(ffi.library.func('int posix_spawnattr_setpgroup(void *attributes, int group)')(attributes,group));
    statusChecked(ffi.setFlags(attributes,2)); // POSIX_SPAWN_SETPGROUP, not a new session.
    statusChecked(ffi.spawn(pid,'/bin/sh',actions,attributes,['/bin/sh','-c',"printf 'ready\\n'; IFS= read -r ignored",null],[null]));
  } finally {ffi.actionsDestroy(actions);ffi.attrDestroy(attributes);closeFd(inputRead);closeFd(outputWrite);if(errors)closeFd(errors[1]);if(discard!==null)closeSync(discard);}
  const child=new OwnedChild(pid[0]!),actual=ffi.library.func('int getpgid(int pid)')(child.pid);
  assert.equal(actual,group===0?child.pid:group);assert.notEqual(actual,ffi.library.func('int getpgrp(void)')());
  nonBlocking(outputRead);nonBlocking(inputWrite);if(errors)nonBlocking(errors[0]);
  const line=await timeout(WAIT,(async()=>{const chunks:Uint8Array[]=[];for(;;){const buffer=Buffer.alloc(8192),count=readFd(outputRead,buffer);if(count===null){await sleep(2);continue;}
    assert.ok(count>0);chunks.push(buffer.subarray(0,count));const data=Buffer.concat(chunks);if(data.includes(10))return data;}})());
  assert.equal(line.toString(),'ready\n');if(keepStreams)assert.equal(line.subarray(line.indexOf(10)+1).length,0);else closeFd(outputRead);
  return {child,input:new PipeInput(inputWrite),stdout:outputRead,stderr:errors?.[0]??null,pid:child.pid};
}
export async function observeExitWithoutReap(pid:number):Promise<void> {
  // Same started blocking operation and WNOWAIT observer as original; it never polls child.wait/tryWait.
  await timeout(WAIT,posix().spawnBlocking(()=>{
    const info=posix().siginfo.zeroed();
    const result=posix().waitid(posix().P_PID,pid,info,posix().WEXITED|posix().WNOWAIT);
    assert.equal(result,0,String(osError()));assert.equal(info.siCode,posix().CLD_EXITED);
    assert.equal(info.siPid(),pid);assert.equal(info.siStatus(),1);
  }));
}
export const naturalExit=():ProcessExit=>({code:1,signal:null});
export function assertDenied(error:unknown,expected:ProcessIoOperation):void {
  assert.ok(error instanceof ProcessError);assert.equal(error.kind,'OperationIo');assert.equal(error.operation,expected);
  assert.equal(error.ioKind,'PermissionDenied');assert.equal(error.rawOsError,1);
}
export function killpg(pid:number,signal:number):void {checked(posix().kill(-pid,signal));}
