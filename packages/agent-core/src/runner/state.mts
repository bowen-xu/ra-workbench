// Mutable values owned by the original run_inner/sample call; no global runner state.
import type { ModelRequest, ModelMessage } from '../model/types.mts';
import { RunError } from './error.mts';

export type RunRequest = Omit<ModelRequest, 'messages' | 'requestId'> & {
  messages: ModelMessage[];
  requestId: string;
};

export interface RunState {
  readonly usedCalls: Set<string>;
  toolCount: bigint;
  outputBytes: bigint;
  failedAttempts: number;
  readonly usage: TurnUsage;
}

export interface TurnUsage {
  input: bigint | null;
  output: bigint | null;
}

export function checkedUsizeAdd(left: bigint, right: bigint): bigint {
  const result = left + right;
  if (result > (1n << 64n) - 1n)
    throw new RunError('Budget');
  return result;
}

export function sumUsage(previous: bigint | null, next: bigint | null): bigint | null {
  if (previous === null || next === null)
    return null;
  const value = previous + next;
  if (value > 9007199254740991n)
    throw new RunError('Budget');
  return value;
}
