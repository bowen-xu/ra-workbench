// Original execution/context_budget.rs: opaque provider windows also consume the byte guard.
import type { ContextCheckpoint } from '@research-assistant/agent-core/context/checkpoint';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AgentExecution } from '../execution.mts';

export function contextInputLimit(this: AgentExecution, checkpoint: ContextCheckpoint | null): bigint {
  if (checkpoint?.output.kind !== 'remote_window')
    return this.maxInputBytes;
  let bytes: bigint;
  try {
    bytes = BigInt(encodeJsonValue(checkpoint.output.value).length);
  } catch {
    throw RunError.fromModel(new ModelError('InvalidStream'));
  }
  if (bytes > this.maxInputBytes)
    throw new RunError('Budget');
  return this.maxInputBytes - bytes;
}
