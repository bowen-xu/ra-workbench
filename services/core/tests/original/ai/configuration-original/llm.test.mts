/** Both original llm_configuration.rs inline tests; no model discovery request. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalog, validateBaseUrl} from '../../../../src/ai/llm-configuration.mts';
test('catalog_contains_provider_level_defaults_and_capabilities', () => {
  const value = catalog(), qwen = value.providers.find(provider => provider.id === 'qwen'); assert.ok(qwen);
  assert.ok(qwen.modelKinds.includes('embedding')); assert.ok(qwen.defaultBaseUrls[0]?.includes('compatible-mode/v1'));
  assert.equal(value.providers.some(provider => provider.id === 'qwen-embedding'), false);
});
test('provider_urls_are_restricted_to_catalog_domains', () => {
  validateBaseUrl('deepseek', 'https://api.deepseek.com'); validateBaseUrl('qwen', 'https://example.aliyuncs.com/v1');
  assert.throws(() => validateBaseUrl('deepseek', 'https://example.com')); assert.throws(() => validateBaseUrl('qwen', 'http://example.aliyuncs.com/v1'));
});
