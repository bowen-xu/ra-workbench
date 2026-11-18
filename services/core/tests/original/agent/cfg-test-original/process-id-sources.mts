/** Complete original process/{owner,pipe}.rs cfg(test)::process_id bodies. */
import assert from 'node:assert/strict';
import type {ProcessOwner} from '../../../../src/agent/process/owner.mts';
import type {PipeProcess} from '../../../../src/agent/process/pipe.mts';
export function ownerProcessId(owner: ProcessOwner): number {
  const pid = owner.child.pid;
  assert.ok(pid !== null && pid !== undefined, 'owned child has not been reaped');
  return pid;
}
export function pipeProcessId(pipe: PipeProcess): number {return ownerProcessId(pipe.owner);}
