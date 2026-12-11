// Original agent/tool_arguments.rs. Target-owned object decoding never echoes model arguments.
import { RunError } from '@research-assistant/agent-core/runner';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { readShape, type Serde } from '@research-assistant/workbench-backend-sdk/serde';

export function decodeObject<T>(arguments_: JsonValue, guidance: string, serde: Serde<T>): T {
  if (arguments_ === null || typeof arguments_ !== 'object' || Array.isArray(arguments_)) {
    throw new RunError('ToolArguments', guidance);
  }
  try {
    return readShape(serde.shape, structuredClone(arguments_)) as T;
  } catch {
    throw new RunError('ToolArguments', guidance);
  }
}
