// Original agent-core/src/resilience.rs three inline tests at c54f796; not run.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ModelError} from '../../src/model/types.mts';
import {DEFAULT_RETRY_POLICY, decideRetry, type RetryPolicy} from '../../src/resilience.mts';
test('structured_server_failures_retry_but_context_and_quota_do_not', () => {
  for (const error of [new ModelError('TimedOut'), new ModelError('ConnectionFailed'), new ModelError('ResponseReadFailed'),
    new ModelError('ServerOverloaded'), new ModelError('InternalServerError'), new ModelError('UnexpectedStatus', 500), new ModelError('UnexpectedStatus', 503)]) {
    assert.equal(decideRetry(DEFAULT_RETRY_POLICY, error, 1).kind, 'retry');
    assert.equal(decideRetry(DEFAULT_RETRY_POLICY, error, 5).kind, 'retry');
    assert.deepEqual(decideRetry(DEFAULT_RETRY_POLICY, error, 6), {kind: 'stop'});
  }
  for (const error of [new ModelError('ContextWindowExceeded'), new ModelError('UsageLimitReached'), new ModelError('Authentication'),
    new ModelError('HttpAuthentication', 401), new ModelError('HttpAuthentication', 403), new ModelError('InvalidRequest'),
    new ModelError('UnexpectedStatus', 302), new ModelError('UnexpectedStatus', 422)]) {
    assert.deepEqual(decideRetry(DEFAULT_RETRY_POLICY, error, 1), {kind: 'stop'});
  }
});
test('retries_only_transient_model_failures_with_bounded_backoff', () => {
  const policy: RetryPolicy = {max_attempts: 4, base_delay_ms: 10n, max_delay_ms: 15n};
  assert.deepEqual(decideRetry(policy, new ModelError('RateLimited'), 1), {kind: 'retry', delay_ms: 10n});
  assert.deepEqual(decideRetry(policy, new ModelError('HttpRateLimited', 429), 1), decideRetry(policy, new ModelError('RateLimited'), 1));
  assert.deepEqual(decideRetry(policy, new ModelError('Unavailable'), 2), {kind: 'retry', delay_ms: 15n});
  assert.deepEqual(decideRetry(policy, new ModelError('IncompleteStream'), 4), {kind: 'stop'});
});
test('cancellation_auth_and_invalid_requests_never_retry', () => {
  for (const error of [new ModelError('Canceled'), new ModelError('Authentication'), new ModelError('InvalidRequest'),
    new ModelError('UnsupportedCapability'), new ModelError('UnsupportedResponseType'), new ModelError('BudgetExceeded')]) {
    assert.deepEqual(decideRetry(DEFAULT_RETRY_POLICY, error, 1), {kind: 'stop'});
  }
});
