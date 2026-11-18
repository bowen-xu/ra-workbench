/** All three original shared_responses.rs adapter tests, no inference. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {providerInput, providerError} from '../../../../src/ai/shared-responses.mts';
import {mapModelError} from '../../../../src/ai/paper-reading-shared-transport.mts';
import {ModelError} from '@research-assistant/agent-core/model';

test('managed_tasks_have_no_legacy_system_prompt_or_excerpt_message', () => {
  const input = providerInput({modelId: 'fixture', messages: [], maxOutputTokens: 64, thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 30_000n});
  assert.equal(input.systemText, null); assert.deepEqual(input.messages, []);
});
test('model_diagnostic_survives_the_legacy_provider_adapter', () => {
  for (const cause of [new ModelError('HttpAuthentication', 401), new ModelError('HttpAuthentication', 403), new ModelError('HttpRateLimited', 429), new ModelError('ConnectionFailed')]) {
    const mapped = providerError(mapModelError(cause)); assert.deepEqual(mapped.modelError, cause);
  }
});
test('legacy_generation_input_is_a_thin_shared_transport_adapter', () => {
  const input = providerInput({modelId: 'gpt-5.6-sol', messages: [{role: 'system', content: 'Use schema v1'}, {role: 'user', content: 'Return JSON'}],
    maxOutputTokens: 64, thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 30_000n});
  assert.equal(input.messages.length, 1); assert.ok(input.systemText?.includes('Use schema v1')); assert.equal(input.messages[0]?.text, 'Return JSON');
  assert.ok(input.messages.every(message => message.images.length === 0));
});
