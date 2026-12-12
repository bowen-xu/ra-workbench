// Original responses_legacy_retry.rs, c54f796; bounded Codex client retry policy e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError } from '@research-assistant/agent-core/model';

export class LegacyCompactionRetryPolicy {
  static readonly NONE = new LegacyCompactionRetryPolicy(0, 0n);
  static readonly NATIVE = new LegacyCompactionRetryPolicy(3, 250n);
  constructor(readonly max_retries: number, readonly base_delay: bigint) {
    if (max_retries > 5 || base_delay > 30000n)
      throw new ModelError('InvalidRequest');
  }
  static new(maxRetries: number, baseDelay: bigint) {
    return new LegacyCompactionRetryPolicy(maxRetries, baseDelay);
  }
  delay(error: ModelError, failures: number): bigint | null {
    if (failures >= this.max_retries || ![
      "Unavailable",
      "TimedOut",
      "ConnectionFailed",
      "ResponseReadFailed",
      "RateLimited",
      "HttpRateLimited",
      "ServerOverloaded",
      "InternalServerError",
    ].includes(error.code) && !(error.code === 'UnexpectedStatus' && error.status !== undefined && error.status >= 500 && error.status <= 599)) {
      return null;
    }
    const delay = this.base_delay * (1n << BigInt(failures));
    return delay < 30000n ? delay : 30000n;
  }
}
