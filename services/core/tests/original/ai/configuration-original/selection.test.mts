/** All eight original model selection/preparation cases and their true owners. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentHost, AgentModelPreparationError} from '../../../../src/ai/agent-configuration.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {OutputTokenParameter} from '../../../../src/agent/model/chat-request.mts';
import {ResponsesContinuation} from '../../../../src/agent/model/responses-continuation.mts';
import {ModelError} from '@research-assistant/agent-core/model';
import {fixture, route, selection, preparationError, UnavailableChatGpt} from './fixture.mts';

test('override_then_host_route_then_default_and_snapshot_remains_frozen', async t => {
  const f = await fixture(); t.after(() => f.close()); await route(f, 'use_case', 'source_reading_chat', 'qwen', 'reading-model');
  const reading = await f.resolver.prepare(AgentHost.Reading, null), writing = await f.resolver.prepare(AgentHost.Writing, null);
  const overridden = await f.resolver.prepare(AgentHost.Reading, selection('deepseek', ' once '));
  assert.equal(reading.identity().modelId, 'reading-model'); assert.equal(writing.identity().modelId, 'global-model'); assert.equal(overridden.identity().modelId, 'once');
  await route(f, 'default', 'text', 'deepseek', 'new-default'); assert.equal(writing.identity().modelId, 'global-model');
  assert.equal((await f.resolver.prepare(AgentHost.Notes, null)).identity().modelId, 'new-default');
  assert.equal((await f.resolver.prepare(AgentHost.Reading, null)).identity().modelId, 'reading-model');
  // Original construction creates a client only; no request is made.
  const chat = writing.intoChatTransport({vision: false, tools: true, parallelTools: false, reasoningEfforts: []}, OutputTokenParameter.MaxTokens); t.after(() => chat[Symbol.asyncDispose]());
});
test('disabled_missing_or_unknown_selection_never_falls_back_to_global', async t => {
  const f = await fixture(); t.after(() => f.close()); await f.db.run("update llm_provider_configs set enabled=0 where provider_id='qwen'");
  await assert.rejects(f.resolver.prepare(AgentHost.Reading, selection('qwen', 'model')), preparationError('Disabled'));
  await assert.rejects(f.resolver.prepare(AgentHost.Review, selection('unknown', 'model')), preparationError('Settings'));
  await f.resolver.credentials.delete('deepseek'); await assert.rejects(f.resolver.prepare(AgentHost.Writing, null), preparationError('Credentials'));
});
test('chatgpt_selection_does_not_read_api_key_store_or_invoke_old_runtime', async t => {
  const f = await fixture(); t.after(() => f.close());
  assert.ok(Reflect.set(f.resolver, 'credentials', JsonCredentialStore.fromPath(f.directory)));
  await assert.rejects(f.resolver.prepare(AgentHost.Writing, selection('openai', 'codex-model')), preparationError('ChatGptTransportUnavailable'));
});
test('stored_endpoint_tampering_and_invalid_override_fail_before_transport', async t => {
  const f = await fixture(); t.after(() => f.close()); await assert.rejects(f.resolver.prepare(AgentHost.Writing, selection('deepseek', ' ')), preparationError('Settings'));
  await f.db.run("update llm_provider_configs set base_url='https://invalid.example' where provider_id='deepseek'");
  await assert.rejects(f.resolver.prepare(AgentHost.Writing, null), preparationError('Settings'));
});
test('deleted_routes_leave_no_implicit_provider_default', async t => {
  const f = await fixture(); t.after(() => f.close()); await f.db.run('delete from llm_model_routes');
  await assert.rejects(f.resolver.prepare(AgentHost.Notes, null), preparationError('Settings'));
});
test('explicit_reasoning_survives_legacy_normalization_and_freezes_before_transport', async t => {
  const f = await fixture(); t.after(() => f.close());
  const prepared = await f.resolver.prepare(AgentHost.Writing, {...selection('deepseek', 'fixture'), reasoningEffort: 'medium'});
  assert.equal(prepared.reasoningEffort(), 'medium');
  assert.throws(() => prepared.intoChatTransport({vision: false, tools: true, parallelTools: false, reasoningEfforts: []}, OutputTokenParameter.MaxTokens), error => error instanceof AgentModelPreparationError && error.kind === 'Transport' && error.modelError instanceof ModelError && error.modelError.code === 'UnsupportedCapability');
});
test('cached_fixture_prepares_without_touching_keys_or_starting_inference', async t => {
  const f = await fixture(); t.after(() => f.close()); assert.ok(Reflect.set(f.resolver, 'credentials', JsonCredentialStore.fromPath(f.directory)));
  const source = new UnavailableChatGpt(); f.resolver.chatgpt = source;
  const prepared = await f.resolver.prepare(AgentHost.Writing, selection('openai', 'gpt-5.6-terra')); assert.equal(prepared.isChatgpt(), true);
  const model = structuredClone(prepared.identity()), effort = prepared.reasoningEffort();
  const state = ResponsesContinuation.new(randomUUID(), model, 16384n);
  const transport = prepared.intoChatgptTransport({vision: true, tools: true, parallelTools: false, reasoningEfforts: effort === null ? [] : [effort]}, state);
  t.after(() => transport[Symbol.asyncDispose]());
  assert.equal(source.calls, 0);
  await assert.rejects(transport.start({capturedHistory: null, requestId: randomUUID(), model, messages: [{kind: 'user', content: [{kind: 'text', text: 'fixture'}], sourceItemId: null}],
    tools: [], maxOutputTokens: 128, parallelToolCalls: false, reasoningEffort: effort}), error => error instanceof ModelError && error.code === 'Authentication');
  assert.equal(source.calls, 1); await f.db.run("update llm_provider_configs set enabled=0 where provider_id='openai'");
  await assert.rejects(f.resolver.prepare(AgentHost.Writing, selection('openai', 'fixture-model')), preparationError('Disabled'));
});
test('fast_mode_is_resolved_only_for_supported_openai_models', async t => {
  const f = await fixture(); t.after(() => f.close()); f.resolver.chatgpt = new UnavailableChatGpt();
  for (const [provider, model, tier, allowed] of [['openai', 'gpt-5.6-terra', 'fast', true], ['openai', 'gpt-5.6-terra', 'default', true], ['openai', 'fixture-model', 'fast', false], ['openai', 'gpt-5.6-terra', 'flex', false], ['deepseek', 'global-model', 'fast', false]] as const) {
    const prepared = f.resolver.prepare(AgentHost.Writing, {...selection(provider, model), serviceTier: tier});
    if (allowed) assert.equal((await prepared).serviceTier(), tier); else await assert.rejects(prepared, preparationError('Settings'));
  }
});
