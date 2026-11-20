import {pipeFromOwned,pipeOwner} from './private-fixture.mts';
// Original process/pipe/pending_group_tests.rs: real pending group cleanup after cached root exit.
import test from 'node:test';import assert from 'node:assert/strict';
import {PipeProcess,ProcessIoOperation} from '../../../../src/agent/process.mts';
import {ProcessOwner} from '../../../../src/agent/process/owner.mts';
import {darwin,timeout} from './fixture.mts';
import {spawn,observeExitWithoutReap,assertDenied,WAIT} from './owned-child-fixture.mts';
test('next_output_keeps_pending_group_failure_after_caching_the_root_exit',{skip:!darwin},async()=>{
  const root=await spawn(0,true),sibling=await spawn(root.pid,true);
  // Original test constructs the production pipe fields from actual remaining descriptors; no state is assigned.
  const value=pipeFromOwned(new ProcessOwner(root.child),root.stdout,root.stderr!);
  root.input!.close();await observeExitWithoutReap(root.pid);sibling.input!.close();sibling.input=null;await observeExitWithoutReap(sibling.pid);
  await assert.rejects(timeout(WAIT,value.nextOutput()),error=>{assertDenied(error,ProcessIoOperation.GroupCleanupAfterWait);return true;});
  assert.equal(value.exit()?.code,1);assert.ok(!pipeOwner(value).isSettled());
  await assert.rejects(timeout(WAIT,value.nextOutput()),error=>{assertDenied(error,ProcessIoOperation.GroupCleanupAfterWait);return true;});
  assert.ok(!pipeOwner(value).isSettled());
  assert.equal(sibling.child.tryWait()?.code,1);assert.equal(await timeout(WAIT,value.nextOutput()),null);assert.ok(pipeOwner(value).isSettled());
  assert.equal(await value.nextOutput(),null);
});
