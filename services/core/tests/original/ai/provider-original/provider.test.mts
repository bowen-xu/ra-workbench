/** All six original provider/tests.rs tests; no live provider calls. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {FixtureGenerationProvider, CancellationSignal, capabilitiesFor, ProviderError, ProviderErrorKind} from '../../../../src/ai/provider/index.mts';
import {CandidatePayloadSerde, candidatePayloadKind} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {assertFrozenFixture, request, suggestionRequest, researchRequest} from './fixture.mts';

test('fixture_provider_uses_the_same_typed_contract_without_credentials', async () => {
  const provider = FixtureGenerationProvider.default(), capabilities = provider.capabilities();
  assert.equal(capabilities.providerId, 'fixture-generation'); assert.equal(capabilities.isCloud, false);
  const response = await provider.generate(request('jsonObject'), new CancellationSignal());
  assert.equal(response.modelId, 'fixture-v1'); assert.equal(response.usage.inputTokens, 12n);
  decodeJsonValue(Buffer.from(response.content));
});
test('qwen_generation_capabilities_include_vision_streaming', () => {
  const capabilities = capabilitiesFor('qwen'); assert.ok(capabilities);
  assert.equal(capabilities.supportsVisionInput, true); assert.equal(capabilities.supportsStreaming, true); assert.equal(capabilities.supportsCancellation, true);
});
test('fixture_provider_returns_all_frozen_suggestion_contracts', async () => {
  const provider = FixtureGenerationProvider.default();
  for (const kind of ['concept_suggestion_v1', 'definition_suggestion_v1', 'relation_suggestion_v1', 'attention_suggestion_v1']) {
    const response = await provider.generate(suggestionRequest(kind), new CancellationSignal());
    await assertFrozenFixture(kind, response.content);
    const payload = CandidatePayloadSerde.decode(Buffer.from(response.content)); assert.equal(candidatePayloadKind(payload), kind);
  }
});
test('fixture_provider_returns_both_frozen_research_candidate_contracts', async () => {
  const provider = FixtureGenerationProvider.default();
  for (const kind of ['reference_record_candidate_v1', 'derived_research_view_v1']) {
    const response = await provider.generate(researchRequest(kind), new CancellationSignal());
    await assertFrozenFixture(kind, response.content);
    const payload = CandidatePayloadSerde.decode(Buffer.from(response.content)); assert.equal(candidatePayloadKind(payload), kind);
  }
});
test('cancellation_stops_a_delayed_fixture_without_persisting_a_response', async () => {
  const provider = FixtureGenerationProvider.withBehavior({kind: 'delayed', content: 'late response', delayMs: 30_000n});
  const cancellation = new CancellationSignal();
  const cancelTask = (async () => {await yieldNow(); await cancellation.cancel();})();
  await assert.rejects(provider.generate(request('jsonObject'), cancellation), error => error instanceof ProviderError && error.kind === 'Canceled');
  await cancelTask;
});
test('retryability_is_explicit_and_bounded_to_transient_categories', async () => {
  for (const retryable of ['RateLimited', 'TemporaryUnavailable', 'Timeout'] as const) assert.equal(ProviderErrorKind.isRetryable(retryable), true);
  for (const permanent of ['Authentication', 'InsufficientBalance', 'InvalidRequest', 'InvalidResponse', 'ForbiddenToolCall'] as const) assert.equal(ProviderErrorKind.isRetryable(permanent), false);
  const provider = FixtureGenerationProvider.withBehavior({kind: 'failure', failure: 'RateLimited'});
  const error = await provider.generate(request('jsonObject'), new CancellationSignal()).then(() => assert.fail('fixture failure'), error => error);
  assert.ok(error instanceof ProviderError); assert.equal(ProviderErrorKind.code(error.kind), 'rate_limited');
});
