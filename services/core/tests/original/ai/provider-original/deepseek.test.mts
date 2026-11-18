/** Original DeepSeek request/decoder/error cases consume the same producers. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fromGeneration, intoGeneration, mapHttpError} from '../../../../src/ai/provider/deepseek.mts';
import {DeepSeekRequestSerde, DeepSeekResponseSerde} from '../../../../src/ai/provider/deepseek.wire.mts';
import type {GenerationRequest} from '../../../../src/ai/provider/model.mts';
import {ProviderError} from '../../../../src/ai/provider/model.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {json, object} from './fixture.mts';

function request(): GenerationRequest {
  return {modelId: 'deepseek-v4-flash', messages: [{role: 'user', content: 'Return a synthetic JSON object.'}], maxOutputTokens: 120,
    thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 5000n};
}
test('request_sets_thinking_and_json_mode_without_tools_or_streaming', () => {
  const value = object(decodeJsonValue(DeepSeekRequestSerde.encode(fromGeneration(request()))));
  assert.equal(object(value.thinking).type, 'disabled'); assert.equal(object(value.response_format).type, 'json_object');
  assert.equal(value.stream, false); assert.equal(Object.hasOwn(value, 'tools'), false); assert.equal(Object.hasOwn(value, 'user_id'), false);
});
test('response_decoder_uses_actual_model_and_usage_without_reasoning_content', () => {
  const payload = DeepSeekResponseSerde.decode(Buffer.from(json({model: 'deepseek-v4-flash-20260804',
    choices: [{finish_reason: 'stop', message: {content: '{"ok":true}', reasoning_content: 'must not enter the normalized result'}}],
    usage: {prompt_tokens: 20n, completion_tokens: 8n, prompt_cache_hit_tokens: 5n, prompt_cache_miss_tokens: 15n}})));
  const response = intoGeneration(payload);
  assert.equal(response.modelId, 'deepseek-v4-flash-20260804'); assert.equal(response.content, '{"ok":true}'); assert.equal(response.usage.cacheHitTokens, 5n);
});
test('unsafe_completion_states_and_http_failures_have_stable_categories', () => {
  for (const [finishReason, expected] of [['length', 'TruncatedOutput'], ['content_filter', 'ContentFiltered'], ['tool_calls', 'ForbiddenToolCall'], ['insufficient_system_resource', 'TemporaryUnavailable']] as const) {
    const payload = DeepSeekResponseSerde.decode(Buffer.from(json({model: 'deepseek-v4-flash', choices: [{finish_reason: finishReason, message: {content: 'ignored'}}]})));
    assert.throws(() => intoGeneration(payload), error => error instanceof ProviderError && error.kind === expected);
  }
  assert.equal(mapHttpError(401, null).kind, 'Authentication');
  const limited = mapHttpError(429, '3'); assert.equal(limited.kind, 'RateLimited'); assert.equal(limited.retryAfterMs, 3000n);
  assert.equal(mapHttpError(503, null).kind, 'TemporaryUnavailable');
});
