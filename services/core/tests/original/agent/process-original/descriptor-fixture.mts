import koffi from 'koffi';
// Original descriptor tests' intentionally inheritable FD and std::Command positive control.
import assert from 'node:assert/strict';import {setTimeout as sleep} from 'node:timers/promises';
import {OwnedChild} from '../../../../src/agent/process/owner.mts';
import {DescriptorPlan} from '../../../../src/agent/process/descriptors.mts';
import {posix,pipe,closeFd,checked,statusChecked,readFd} from '../../../../src/agent/process/posix.mts';
import {PipeProcess,OutputStream} from '../../../../src/agent/process.mts';
import {timeout} from './fixture.mts';
export function inheritable(fd:number,minimum:number):number {
  const duplicate=checked(posix().fcntl(fd,0,'int',minimum));assert.equal(posix().fcntl(duplicate,1),0);return duplicate;
}
export async function output(value:PipeProcess):Promise<Buffer>{return timeout(10000,(async()=>{const chunks:Uint8Array[]=[];
  for(;;){const chunk=await value.nextOutput();if(chunk===null)return Buffer.concat(chunks);if(chunk.stream===OutputStream.Stdout)chunks.push(chunk.bytes);}})());}
export async function ordinaryCommand(program:string,args:string[],plan:DescriptorPlan|null=null):Promise<{status:{code:number|null;signal:number|null};stdout:Buffer}> {
  // Std's positive control retains the intentionally non-CLOEXEC descriptor. Core isolation is used only when the source test passes its plan.
  const ffi=posix(),[read,write]=pipe(),actions=Buffer.alloc(1024),attrs=Buffer.alloc(1024),pid=new Int32Array(1);
  statusChecked(ffi.actionsInit(actions));statusChecked(ffi.attrInit(attrs));
  try{statusChecked(ffi.dup2(actions,write,1));if(plan!==null)statusChecked(ffi.setFlags(attrs,plan.apply(actions)));
    statusChecked(ffi.spawn(pid,program,actions,attrs,[program,...args,null],null));}
  finally{ffi.actionsDestroy(actions);ffi.attrDestroy(attrs);closeFd(write);}
  const child=new OwnedChild(pid[0]!),chunks:Uint8Array[]=[];
  try{for(;;){const buffer=Buffer.alloc(8192),count=readFd(read,buffer);if(count===null){await sleep(2);continue;}if(count===0)break;chunks.push(buffer.subarray(0,count));}
    return{status:await child.wait(),stdout:Buffer.concat(chunks)};}
  finally{closeFd(read);}
}
export function socketPair():readonly[number,number]{const fds=new Int32Array(2);checked(posix().library.func('int socketpair(int domain, int type, int protocol, int *fds)')(1,1,0,fds));return[fds[0]!,fds[1]!] as const;}

/** Original UnixStream::set_read_timeout, using the actual socket and native timeval ABI. */
export function setReadTimeout(fd:number,milliseconds:number):void {
  assert.ok(Number.isSafeInteger(milliseconds)&&milliseconds>0);
  const timeval=koffi.struct({tv_sec:'long',tv_usec:'long'}),value=Buffer.alloc(koffi.sizeof(timeval));
  koffi.encode(value,timeval,{tv_sec:Math.floor(milliseconds/1000),tv_usec:milliseconds%1000*1000});
  const set=posix().library.func('int setsockopt(int socket, int level, int option, const void *value, unsigned int length)');
  checked(set(fd,process.platform==='darwin'?0xffff:1,process.platform==='darwin'?0x1006:20,value,value.length));
}
