// Run with node --experimental-transform-types --experimental-test-module-mocks --test.
import assert from 'node:assert/strict';
import {mock, test} from 'node:test';
import {ModelError} from '@research-assistant/agent-core/model';
import {ProviderInputSerde} from '@research-assistant/workbench-backend-sdk/generation/provider';
import {AiError} from '../../src/ai/error.mts';

// Keep the real adapter and codecs. Inference is an external effect and must
// never run in these contract tests, including when an assertion fails.
mock.module('../../src/ai/paper-reading-shared-transport.mts', {
  namedExports: {
    callPreparedText() {throw new Error('unexpected model request');},
  },
});
const {providerError, providerMessagesInput} = await import('../../src/ai/shared-responses.mts');

test('shared Responses input satisfies the canonical SDK role contract', () => {
  const input = providerMessagesInput([
    {role: 'system', content: 'Use schema v1'},
    {role: 'user', content: 'Return JSON'},
  ]);
  const decoded = ProviderInputSerde.decode(ProviderInputSerde.encode(input));
  assert.equal(decoded.messages[0]?.role, 'user');
  assert.equal(decoded.messages[0]?.text, 'Return JSON');
  assert.deepEqual(decoded.messages[0]?.images, []);
  assert.ok(decoded.systemText?.includes('Use schema v1'));
  assert.deepEqual(providerMessagesInput([]), {
    auditText: 'shared-agent-responses:text-generation', systemText: null, messages: [],
  });
});

test('legacy provider adaptation preserves the exact canonical model diagnostic', () => {
  for (const [cause, code] of [
    [new ModelError('HttpAuthentication', 401), 'authentication'],
    [new ModelError('HttpAuthentication', 403), 'authentication'],
    [new ModelError('HttpRateLimited', 429), 'rate_limited'],
    [new ModelError('ConnectionFailed'), 'temporary_unavailable'],
  ] as const) {
    const mapped = providerError(new AiError('Model', {code, cause}));
    assert.strictEqual(mapped.modelError, cause);
    assert.equal(mapped.modelError?.status, cause.status);
    assert.equal(mapped.code(), code);
    assert.equal(mapped.retryAfterMs, null);
  }
});

test('non-model and malformed causes do not acquire a model identity', () => {
  const cause = new ModelError('HttpAuthentication', 401);
  assert.equal(providerError(new AiError('Provider', 'authentication')).modelError, null);
  assert.equal(providerError(new AiError('Model', {code: 'authentication', cause: 'unavailable'})).modelError, null);
  assert.equal(providerError(new AiError('CodexVersion', {code: 'authentication', cause})).modelError, null);
});
