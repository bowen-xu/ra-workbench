// Original owner/tests.rs verifies errno mapping, never claims real reaping.
import test from 'node:test';import assert from 'node:assert/strict';
import {groupSignalResult} from '../../../../src/agent/process/owner.mts';
import {unix,errorFromErrno} from './fixture.mts';
test('group_signal_keeps_permission_failure_and_only_original_esrch_success',{skip:!unix},()=>{
  assert.doesNotThrow(()=>groupSignalResult(null));assert.doesNotThrow(()=>groupSignalResult(errorFromErrno(3,'ESRCH')));
  assert.throws(()=>groupSignalResult(errorFromErrno(1,'EPERM')),error=>{assert.ok(error instanceof Error&&'errno'in error&&'code'in error);assert.equal(error.errno,1);assert.equal(error.code,'EPERM');return true;});
});
