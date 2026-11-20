// Original process/error_tests.rs four complete safe operation/errno tests.
import test from 'node:test';import assert from 'node:assert/strict';import {inspect} from 'node:util';
import {constants} from 'node:os';
import {ProcessError,ProcessIoOperation,ioKind} from '../../../../src/agent/process.mts';
import {darwin,errorFromErrno} from './fixture.mts';
test('operation_diagnostic_preserves_native_errno_including_zero',()=>{
  for(const [operation,label] of [[ProcessIoOperation.GroupInterrupt,'group_interrupt'],[ProcessIoOperation.GroupTerminate,'group_terminate'],
    [ProcessIoOperation.ChildStartKill,'child_start_kill'],[ProcessIoOperation.ChildWait,'child_wait'],[ProcessIoOperation.GroupCleanupAfterWait,'group_cleanup_after_wait']] as const) {
    for(const code of [0,constants.errno.EPERM]) {
      const native=errorFromErrno(code,code===0?'UNKNOWN':'EPERM'),expected=ioKind(native),error=ProcessError.operationIo(operation!,native);
      assert.equal(error.kind,'OperationIo');assert.equal(error.operation,operation);assert.equal(error.ioKind,expected);assert.equal(error.rawOsError,code);
      assert.ok(String(error).includes(`operation=${label}`));assert.ok(String(error).includes(`raw_os_error=Some(${code})`));
    }
  }
});
test('missing_errno_is_not_invented_and_private_io_text_is_not_retained',()=>{
  const privateText='synthetic private command and /synthetic/private/path';
  const native=Object.assign(new Error(privateText),{code:'EACCES'}),error=ProcessError.operationIo(ProcessIoOperation.ChildWait,native);
  assert.equal(error.kind,'OperationIo');assert.equal(error.operation,ProcessIoOperation.ChildWait);assert.equal(error.ioKind,'PermissionDenied');assert.equal(error.rawOsError,null);
  assert.ok(String(error).includes('raw_os_error=None'));assert.ok(!String(error).includes(privateText));assert.ok(!inspect(error).includes(privateText));
});
test('ordinary_io_conversion_keeps_the_original_kind_only_variant',()=>{
  const error=ProcessError.fromIo(errorFromErrno(constants.errno.ENOENT,'ENOENT'));assert.equal(error.kind,'Io');assert.equal(error.ioKind,'NotFound');
  assert.equal(error.message,'process I/O failed (NotFound)');
});
test('termination_recovery_keeps_both_fixed_safe_operation_failures',{skip:!darwin},()=>{
  for(const [operation,errno] of [[ProcessIoOperation.ChildWait,constants.errno.ECHILD],[ProcessIoOperation.GroupCleanupAfterWait,constants.errno.EPERM]] as const) {
    const recovery=errorFromErrno(errno,errno===constants.errno.EPERM?'EPERM':'ECHILD');
    const error=ProcessError.terminationRecovery(errorFromErrno(constants.errno.EPERM,'EPERM'),operation,recovery);
    assert.equal(error.kind,'TerminationRecovery');assert.ok(error.initial&&error.recovery,'expected the fixed termination recovery pair');
    assert.equal(error.initial.operation,ProcessIoOperation.GroupTerminate);assert.equal(error.initial.ioKind,'PermissionDenied');assert.equal(error.initial.rawOsError,constants.errno.EPERM);
    assert.equal(error.recovery.operation,operation);assert.equal(error.recovery.rawOsError,errno);assert.equal(error.recovery.ioKind,ioKind(recovery));
    const display=String(error);assert.ok(display.includes('operation=group_terminate'));assert.ok(display.includes(`operation=${operation}`));
    assert.ok(display.includes(`raw_os_error=Some(${constants.errno.EPERM})`));assert.ok(display.includes(`raw_os_error=Some(${errno})`));
  }
  const privateText='synthetic private command /synthetic/private/path';
  const error=ProcessError.terminationRecovery(Object.assign(new Error(privateText),{code:'EACCES'}),ProcessIoOperation.ChildWait,new Error(privateText));
  assert.ok(!inspect(error).includes(privateText));assert.ok(!String(error).includes(privateText));assert.ok(String(error).includes('raw_os_error=None'));
});
