// Original process test scaffolds: isolated tempfile, command, duration, and byte helpers.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import {ProcessError,type ProcessSpec,type ProcessLimits} from '../../../../src/agent/process.mts';
export {sleep};
export const unix=process.platform!=='win32',darwin=process.platform==='darwin';
export function temporary(t:TestContext):string {
  const base=fileURLToPath(new URL('../../../../../../.tmp/',import.meta.url));mkdirSync(base,{recursive:true});
  const path=mkdtempSync(join(base,'original-process-'));t.after(()=>rmSync(path,{recursive:true,force:true}));return path;
}
export const spec=(directory:string,script:string,argv0?:string):ProcessSpec=>({program:'/bin/sh',
  arguments:['-c',script,...(argv0===undefined?[]:[argv0])],directory,environment:new Map()});
export const limits=(executionTimeout=10000):ProcessLimits=>({retainedBytes:1024,executionTimeout,drainTimeout:2000});
export const size=()=>({rows:24,columns:80});
export const pending=()=>new Promise<void>(()=>{});
export const failure=(kind:string,ioKind?:string)=>(error:unknown)=>error instanceof ProcessError&&error.kind===kind&&(ioKind===undefined||error.ioKind===ioKind);
export function errorFromErrno(errno:number,code:string){return Object.assign(new Error('native test error'),{errno,code});}
export async function timeout<T>(ms:number,operation:Promise<T>):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {return await Promise.race([operation,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('original process timeout elapsed')),ms);})]);}
  finally {clearTimeout(timer);}
}
/** Original Tokio timeout drops only the pending cancel-safe read, then joins that caller. */
export async function canceledRead<T>(ms:number,operation:(signal:AbortSignal)=>Promise<T>):Promise<void> {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
  try {await assert.rejects(operation(controller.signal),(error:unknown)=>controller.signal.aborted);}
  finally {clearTimeout(timer);}
}
export const bytes=(value:Uint8Array)=>Buffer.from(value);
