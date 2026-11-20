import {groupPid,groupTerminationFailed,cacheExit} from './private-fixture.mts';
// Original process/owner/macos_tests.rs: five real Darwin zombie/group recovery tests.
import test from 'node:test';import assert from 'node:assert/strict';
import {ProcessOwner} from '../../../../src/agent/process/owner.mts';
import {ProcessError,ProcessIoOperation} from '../../../../src/agent/process.mts';
import {darwin,errorFromErrno,timeout} from './fixture.mts';
import {spawn,observeExitWithoutReap,naturalExit,assertDenied,killpg,WAIT} from './owned-child-fixture.mts';
test('termination_reaps_a_known_zombie_before_retrying_its_group',{skip:!darwin},async()=>{
  const child=await spawn(0),owner=new ProcessOwner(child.child);child.input!.close();await observeExitWithoutReap(child.pid);
  assert.throws(()=>killpg(child.pid,9),(error:unknown)=>(error as NodeJS.ErrnoException).code==='EPERM');
  owner.terminate();assert.deepEqual(owner.exit(),naturalExit());assert.equal(groupPid(owner),null);await timeout(WAIT,owner.wait());
});
test('a_permission_failure_with_a_live_owned_child_is_not_success',{skip:!darwin},async()=>{
  const child=await spawn(0),owner=new ProcessOwner(child.child);
  assert.throws(()=>groupTerminationFailed(owner,errorFromErrno(1,'EPERM')),error=>{assertDenied(error,ProcessIoOperation.GroupTerminate);return true;});
  assert.equal(owner.exit(),null);assert.equal(groupPid(owner),child.pid);assert.equal(owner.child.tryWait(),null);
  owner.terminate();await timeout(WAIT,owner.wait());assert.equal(owner.exit()?.signal,9);child.input!.close();
});
test('a_zombie_leader_does_not_spare_its_live_owned_sibling',{skip:!darwin},async()=>{
  const root=await spawn(0),sibling=await spawn(root.pid),owner=new ProcessOwner(root.child);root.input!.close();await observeExitWithoutReap(root.pid);
  assert.equal(sibling.child.tryWait(),null);owner.terminate();await timeout(WAIT,owner.wait());assert.deepEqual(owner.exit(),naturalExit());
  assert.equal((await timeout(WAIT,sibling.child.wait())).signal,9);assert.equal(groupPid(owner),null);
});
test('cached_root_exit_still_requires_the_pending_live_group_cleanup',{skip:!darwin},async()=>{
  const root=await spawn(0),sibling=await spawn(root.pid),owner=new ProcessOwner(root.child);root.input!.close();await observeExitWithoutReap(root.pid);
  const status=await timeout(WAIT,owner.child.wait());cacheExit(owner,{code:status.code,signal:status.signal});assert.equal(groupPid(owner),root.pid);
  assert.throws(()=>groupTerminationFailed(owner,errorFromErrno(1,'EPERM')),error=>{assertDenied(error,ProcessIoOperation.GroupTerminate);return true;});
  assert.equal(sibling.child.tryWait(),null);await timeout(WAIT,owner.wait());assert.equal((await timeout(WAIT,sibling.child.wait())).signal,9);
  assert.deepEqual(owner.exit(),naturalExit());assert.equal(groupPid(owner),null);
});
test('cached_exit_keeps_failed_group_cleanup_pending_until_confirmed',{skip:!darwin},async()=>{
  const root=await spawn(0),sibling=await spawn(root.pid),owner=new ProcessOwner(root.child);root.input!.close();await observeExitWithoutReap(root.pid);
  sibling.input!.close();sibling.input=null;await observeExitWithoutReap(sibling.pid);assert.equal(owner.exit(),null);
  assert.throws(()=>owner.terminate(),(error:unknown)=>{assert.ok(error instanceof ProcessError&&error.kind==='TerminationRecovery','expected both real group termination failures');
    assert.ok(error.initial&&error.recovery);assert.equal(error.initial.operation,ProcessIoOperation.GroupTerminate);assert.equal(error.recovery.operation,ProcessIoOperation.GroupCleanupAfterWait);
    for(const failure of [error.initial,error.recovery]){assert.equal(failure.ioKind,'PermissionDenied');assert.equal(failure.rawOsError,1);}return true;});
  assert.equal(groupPid(owner),root.pid);assert.deepEqual(owner.exit(),naturalExit());
  await assert.rejects(timeout(WAIT,owner.wait()),error=>{assertDenied(error,ProcessIoOperation.GroupCleanupAfterWait);return true;});
  assert.equal(groupPid(owner),root.pid);assert.deepEqual(owner.exit(),naturalExit());
  assert.equal(sibling.child.tryWait()?.code,1);await timeout(WAIT,owner.wait());assert.equal(groupPid(owner),null);assert.deepEqual(owner.exit(),naturalExit());
});
