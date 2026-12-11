// Port of agent-core/src/resilience.rs at Workbench c54f796: only model-request retries.
import type { ModelError } from './model/types.mts';

export interface RetryPolicy {
  readonly max_attempts: number;
  readonly base_delay_ms: bigint;
  readonly max_delay_ms: bigint;
}
export type RetryDecision = {
  readonly kind: 'retry';
  readonly delay_ms: bigint;
} | {
  readonly kind: 'stop';
};
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  max_attempts: 6,
  base_delay_ms: 250n,
  max_delay_ms: 8000n,
};

export function decideRetry(policy: RetryPolicy, error: ModelError, completedAttempts: number): RetryDecision {
  if (completedAttempts >= policy.max_attempts || !retryable(error)) {
    return { kind: 'stop' };
  }
  const shift = Math.min(Math.max(completedAttempts - 1, 0), 6);
  const multiplied = policy.base_delay_ms * (1n << BigInt(shift));
  const saturated = multiplied > (1n << 64n) - 1n ? (1n << 64n) - 1n : multiplied;
  return {
    kind: 'retry',
    delay_ms: saturated < policy.max_delay_ms ? saturated : policy.max_delay_ms,
  };
}

function retryable(error: ModelError): boolean {
  return [
    "RateLimited",
    "HttpRateLimited",
    "Unavailable",
    "TimedOut",
    "ConnectionFailed",
    "ResponseReadFailed",
    "IncompleteStream",
    "ServerOverloaded",
    "InternalServerError",
  ].includes(error.code)
    || error.code === 'UnexpectedStatus' && error.status !== undefined && error.status >= 500 && error.status <= 599;
}
