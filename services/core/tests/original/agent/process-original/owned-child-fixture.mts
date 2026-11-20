import {Worker} from 'node:worker_threads';
// Original owner/macos_tests/fixture.rs and pipe/pending_group_tests.rs owned-child helpers.
// POSIX child ownership stays on the actual producer; a test worker observes WNOWAIT.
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
interface WaitidObservation {result:number;errno:number;code:number;pid:number;status:number}
function isWaitidObservation(value:unknown):value is WaitidObservation {
  return value!==null&&typeof value==='object'&&['result','errno','code','pid','status'].every(key=>Number.isInteger(Reflect.get(value,key)));
}
export async function observeExitWithoutReap(pid:number):Promise<void> {
  // The original blocking observer never calls child.wait/tryWait and joins its worker.
  const worker=new Worker(new URL('./waitid-worker.mjs',import.meta.url),{workerData:pid});
  let observed:unknown;
  await timeout(WAIT,new Promise<void>((resolve,reject)=>{
    worker.on('message',(value:unknown)=>{observed=value;});
    worker.once('error',reject);
    worker.once('exit',code=>code===0?resolve():reject(new Error('ORIGINAL_WAITID_WORKER_EXIT_'+code)));
  }));
  assert.ok(isWaitidObservation(observed));
  assert.equal(observed.result,0,String(osError(observed.errno)));
  assert.equal(observed.code,1); // Darwin CLD_EXITED.
  assert.equal(observed.pid,pid);assert.equal(observed.status,1);
}
export const naturalExit=():ProcessExit=>({code:1,signal:null});
export function assertDenied(error:unknown,expected:ProcessIoOperation):void {
  assert.ok(error instanceof ProcessError);assert.equal(error.kind,'OperationIo');assert.equal(error.operation,expected);
  assert.equal(error.ioKind,'PermissionDenied');assert.equal(error.rawOsError,1);
}
export function killpg(pid:number,signal:number):void {checked(posix().kill(-pid,signal));}
