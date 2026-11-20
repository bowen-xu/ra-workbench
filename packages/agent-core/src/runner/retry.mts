// Original runner/retry.rs, Codex e363b08c request-scoped retry boundary, Apache-2.0.
// Copyright 2025 OpenAI. Visible failed drafts do not enter executable replay.
import type {TurnRunner} from './turn-runner.mts';
import type {RetryWait} from './contracts.mts';
import type {RunState} from './state.mts';
import {RunError, modelFailureCategory} from './error.mts';
import {ModelError, checkModelSignal} from '../model/types.mts';
import {DEFAULT_RETRY_POLICY, decideRetry} from '../resilience.mts';
export async function retryModelFailure(runner: TurnRunner, turnId: string, attemptId: string, error: ModelError, state: RunState, retryWait: RetryWait, retryAllowed: boolean, signal?: AbortSignal): Promise<void> {
  state.failedAttempts = Math.min(255, state.failedAttempts + 1);
  const decision = retryAllowed ? decideRetry(DEFAULT_RETRY_POLICY, error, state.failedAttempts) : {kind: 'stop' as const};
  await runner.sink.emit({type: 'modelRequestFailed', turnId, attemptId, error: error.message,
    retryable: decision.kind === 'retry', category: modelFailureCategory(error)});
  if (decision.kind !== 'retry') throw RunError.fromModel(error);
  checkModelSignal(signal);
  try {await retryWait.wait(decision.delay_ms, signal);} catch (cause) {
    if (signal?.aborted && cause instanceof DOMException && cause.name === 'AbortError') throw RunError.fromModel(new ModelError('Canceled'));
    throw cause;
  }
}
