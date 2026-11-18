// Original process/registry/tests.rs at c54f796 plus Node owned async-admission regressions.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay,setImmediate as nextTurn} from 'node:timers/promises';
import {constants} from 'node:fs';
import type {WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import {ProcessRegistry,ProcessRegistryError} from '../../src/agent/process/registry.mts';
import {ProcessSession,type ProcessRetention} from '../../src/agent/process/session.mts';
import {ProcessError} from '../../src/agent/process.mts';
import {pipe,posix,nonBlocking,closeFd,readFd,writeFd} from '../../src/agent/process/posix.mts';
import * as pty from '../../src/agent/process/pty-io.mts';
const scope = (): WorkspaceIdentity => ({lease_id:randomUUID(),conversation_id:randomUUID(),turn_id:randomUUID(),environment_id:'test'});
const spec = () => ({program:'/bin/cat',arguments:[],directory:process.cwd(),environment:new Map<string,string>()});
const limits = {retainedBytes:128,executionTimeout:5000,drainTimeout:2000};
const launch = () => ProcessSession.spawn(spec(),limits);
function deferred<T>() {let resolve!:(value:T)=>void;const promise = new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
const failure = (kind:string) => (error:unknown) => error instanceof ProcessRegistryError && error.kind === kind;
function begin(registry:ProcessRegistry,owner:WorkspaceIdentity) {registry.beginTurn(owner.conversation_id,owner.turn_id);}
test('fcntl retains true CLOEXEC and nonblocking empty pipe reads', () => {
  const pair=pipe();try {for(const fd of pair){assert.equal(posix().fcntl(fd,1)&1,1);nonBlocking(fd);assert.equal(posix().fcntl(fd,3)&constants.O_NONBLOCK,constants.O_NONBLOCK);}
    const bytes=Buffer.alloc(1);assert.equal(readFd(pair[0],bytes),null);assert.equal(writeFd(pair[1],Buffer.from('x')),1);assert.equal(readFd(pair[0],bytes),1);assert.equal(bytes.toString(),'x');
  }finally{pair.forEach(closeFd);}
});
test('variadic ioctl resizes an actual PTY and preserves descriptor ownership', () => {
  const [master,slave]=pty.open({rows:24,columns:80});try {pty.resize(master,{rows:35,columns:101});const size=Buffer.alloc(8);assert.equal(posix().ioctl(master.fd,process.platform==='darwin'?0x40087468:0x5413,'void *',size),0);assert.equal(size.readUInt16LE(0),35);assert.equal(size.readUInt16LE(2),101);}finally{master.close();closeFd(slave);}
});
test('identity_checks_precede_reads_writes_and_cancellation',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope();begin(registry,owner);
  try {const id=await registry.start(owner,launch),wrong={...owner,turn_id:randomUUID()};
    await assert.rejects(async()=>registry.write(wrong,id,Buffer.from('bad')),failure('NotFound'));assert.throws(()=>registry.cancel(wrong,id),failure('NotFound'));await assert.rejects(async()=>registry.poll(wrong,id,0),failure('NotFound'));assert.throws(()=>registry.forget(owner,id),failure('Busy'));
    await assert.rejects(registry.start(owner,()=>{assert.fail('must not launch duplicate lease');}),failure('Busy'));
    await registry.write(owner,id,Buffer.from('kept\n'));await registry.closeInput(owner,id);const result=await registry.poll(owner,id,4000);assert.ok(result.kind==='finished');assert.ok(Buffer.from(result.outcome.stdout.head).toString().startsWith('kept'));registry.forget(owner,id);assert.throws(()=>registry.cancel(owner,id),failure('NotFound'));
  }finally{await registry.shutdown();}
});
test('cancel_is_not_blocked_by_a_waiter_and_does_not_cancel_other_turns',{timeout:3000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),other=scope();begin(registry,owner);begin(registry,other);
  try {const id=await registry.start(owner,launch),otherId=await registry.start(other,launch),pending=registry.poll(owner,id,5000);await delay(20);registry.cancelTurn(owner.conversation_id,owner.turn_id);const result=await pending;assert.ok(result.kind==='finished');assert.equal(result.outcome.reason,'cancelled');assert.equal((await registry.poll(other,otherId,0)).kind,'running');await registry.shutdown();await registry.shutdown();await assert.rejects(registry.start(scope(),()=>{assert.fail('closed admission');}),failure('Closing'));}finally{await registry.shutdown();}
});
test('capacity_is_checked_before_spawn_and_completed_handles_remain_counted',{timeout:10000},async()=>{
  const registry=new ProcessRegistry(),handles:{owner:WorkspaceIdentity;id:string}[]=[];
  try {for(let index=0;index<16;index++){const owner=scope();begin(registry,owner);handles.push({owner,id:await registry.start(owner,launch)});}await assert.rejects(registry.start(scope(),()=>{assert.fail('full admission');}),failure('Capacity'));
    const first=handles[0]!;await registry.closeInput(first.owner,first.id);assert.equal((await registry.poll(first.owner,first.id,4000)).kind,'finished');await assert.rejects(registry.start(scope(),()=>{assert.fail('completed handle remains counted');}),failure('Capacity'));registry.forget(first.owner,first.id);const fresh=scope();begin(registry,fresh);await registry.start(fresh,launch);
  }finally{await registry.shutdown();}
});
test('async launch reserves the original lease before any awaited marker step',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>();begin(registry,owner);let entered=0;
  const started=registry.start(owner,async()=>{entered++;await gate.promise;return launch();});
  try {assert.equal(entered,1);assert.throws(()=>registry.ensureScopeEmpty(owner),failure('Busy'));await assert.rejects(registry.start(owner,()=>{entered++;return launch();}),failure('Busy'));assert.equal(entered,1);gate.resolve();const id=await started;registry.cancel(owner,id);assert.equal((await registry.poll(owner,id,4000)).kind,'finished');}finally{gate.resolve();await registry.shutdown();}
});
test('all pending launches count toward capacity and shutdown joins their real late sessions',{timeout:10000},async()=>{
  const registry=new ProcessRegistry(),gate=deferred<void>(),starts:Promise<string>[]=[],expected:Promise<void>[]=[];let entered=0;
  for(let index=0;index<16;index++){const owner=scope();begin(registry,owner);const started=registry.start(owner,async()=>{entered++;await gate.promise;return launch();});starts.push(started);expected.push(assert.rejects(started,failure('Closing')));}
  try {await assert.rejects(registry.start(scope(),()=>{entered++;return launch();}),failure('Capacity'));assert.equal(entered,16);let closed=false;const closing=registry.shutdown().then(()=>{closed=true;});await nextTurn();assert.equal(closed,false);gate.resolve();await Promise.all(expected);await closing;assert.equal(closed,true);await registry.shutdown();}finally{gate.resolve();await Promise.allSettled(starts);await registry.shutdown();}
});
test('stop during launch closes its admission and releases the real late process before rejecting',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>();begin(registry,owner);let session:ProcessSession|undefined;
  const started=registry.start(owner,async()=>{await gate.promise;return session=launch();}),rejected=assert.rejects(started,failure('Closing'));
  try {registry.stopTurn(owner.conversation_id,owner.turn_id);assert.throws(()=>begin(registry,owner),failure('Busy'));gate.resolve();await rejected;assert.ok(session);assert.equal(session.safelyFinished(),true);registry.ensureScopeEmpty(owner);begin(registry,owner);}finally{gate.resolve();await registry.shutdown();}
});
test('finishTurn waits for late process drain and the actual delayed retention release',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>(),cleanup=deferred<void>(),releasing=deferred<void>();begin(registry,owner);let released=false;
  const retention:ProcessRetention={async release(){releasing.resolve();await cleanup.promise;released=true;}},started=registry.start(owner,async()=>{await gate.promise;return ProcessSession.spawnRetained(spec(),limits,null,retention);}),rejected=assert.rejects(started,failure('Closing'));
  try {let finished=false;const finish=registry.finishTurn(owner.conversation_id,owner.turn_id).then(()=>{finished=true;});gate.resolve();await releasing.promise;assert.equal(released,false);assert.equal(finished,false);assert.throws(()=>begin(registry,owner),failure('Busy'));cleanup.resolve();await rejected;await finish;assert.equal(released,true);assert.equal(finished,true);}finally{gate.resolve();cleanup.resolve();await registry.shutdown();}
});
test('a factory failure preserves its ProcessError and releases only its unused reservation',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>(),cause=new ProcessError('ResourceRelease');begin(registry,owner);
  const started=registry.start(owner,async()=>{await gate.promise;throw cause;}),rejected=assert.rejects(started,error=>error instanceof ProcessRegistryError&&error.kind==='Process'&&error.original===cause);
  try {gate.resolve();await rejected;registry.ensureScopeEmpty(owner);const id=await registry.start(owner,launch);registry.cancel(owner,id);assert.equal((await registry.poll(owner,id,4000)).kind,'finished');}finally{gate.resolve();await registry.shutdown();}
});
test('cancelTurn during launch cancels the actual arriving session and preserves its observable result handle',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>();begin(registry,owner);const started=registry.start(owner,async()=>{await gate.promise;return launch();});
  try {registry.cancelTurn(owner.conversation_id,owner.turn_id);gate.resolve();const id=await started,result=await registry.poll(owner,id,4000);assert.ok(result.kind==='finished');assert.equal(result.outcome.reason,'cancelled');registry.forget(owner,id);}finally{gate.resolve();await registry.shutdown();}
});

test('an unconfirmed late resource release remains owned and blocks recovery clearance',{timeout:6000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>();begin(registry,owner);let session:ProcessSession|undefined;
  const started=registry.start(owner,async()=>{await gate.promise;return session=ProcessSession.spawnRetained(spec(),limits,null,{release(){throw new ProcessError('ResourceRelease');}});}),rejected=assert.rejects(started,failure('Busy'));
  registry.stopTurn(owner.conversation_id,owner.turn_id);gate.resolve();await rejected;assert.ok(session);const outcome=await session.finish();assert.equal(outcome.drained,true);assert.equal(outcome.resourceError?.kind,'ResourceRelease');assert.equal(session.safelyFinished(),false);assert.throws(()=>registry.ensureScopeEmpty(owner),failure('Busy'));await assert.rejects(registry.finishTurn(owner.conversation_id,owner.turn_id),failure('Busy'));await assert.rejects(registry.shutdown(),failure('Busy'));registry[Symbol.dispose]();
});
test('a late draining session occupies exactly one capacity slot while its real release remains pending',{timeout:10000},async()=>{
  const registry=new ProcessRegistry(),owner=scope(),gate=deferred<void>(),cleanup=deferred<void>(),releasing=deferred<void>();begin(registry,owner);
  const started=registry.start(owner,async()=>{await gate.promise;return ProcessSession.spawnRetained(spec(),limits,null,{async release(){releasing.resolve();await cleanup.promise;}});}),rejected=assert.rejects(started,failure('Closing'));
  try {registry.stopTurn(owner.conversation_id,owner.turn_id);gate.resolve();await releasing.promise;for(let index=0;index<15;index++){const other=scope();begin(registry,other);await registry.start(other,launch);}await assert.rejects(registry.start(scope(),()=>{assert.fail('only sixteen live or pending slots');}),failure('Capacity'));cleanup.resolve();await rejected;}finally{gate.resolve();cleanup.resolve();await registry.shutdown();}
});
