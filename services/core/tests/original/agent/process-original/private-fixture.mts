// Rust child-module access, kept entirely in tests and checked against actual producers.
import assert from 'node:assert/strict';
import {PipeProcess, type ProcessExit} from '../../../../src/agent/process.mts';
import {ProcessOwner} from '../../../../src/agent/process/owner.mts';

export function groupPid(owner:ProcessOwner):number|null {
  const group:unknown=Reflect.get(owner,'group');
  assert.ok(group!==null&&typeof group==='object');
  const pid:unknown=Reflect.get(group,'pid');
  assert.ok(pid===null||typeof pid==='number'&&Number.isInteger(pid)&&pid>1);
  return pid;
}
export function groupTerminationFailed(owner:ProcessOwner,cause:unknown):void {
  const method:unknown=Reflect.get(owner,'groupTerminationFailed');
  assert.ok(typeof method==='function');
  Reflect.apply(method,owner,[cause]);
}
export function cacheExit(owner:ProcessOwner,status:ProcessExit):void {
  assert.equal(Reflect.set(owner,'exitValue',status),true);
}
export function pipeFromOwned(owner:ProcessOwner,stdout:number,stderr:number):PipeProcess {
  const value:unknown=Reflect.construct(PipeProcess,[owner,stdout,stderr]);
  assert.ok(value instanceof PipeProcess);
  return value;
}
export function pipeOwner(value:PipeProcess):ProcessOwner {
  const owner:unknown=Reflect.get(value,'owner');
  assert.ok(owner instanceof ProcessOwner);
  return owner;
}
