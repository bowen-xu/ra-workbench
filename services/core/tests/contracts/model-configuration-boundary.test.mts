import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join, dirname} from 'node:path';
import {ModelError, type ModelCapabilities} from '@research-assistant/agent-core/model';
import {AgentModelPreparationError, AgentModelResolver, PreparedAgentModel} from '../../src/ai/agent-configuration.mts';
import {JsonCredentialStore, ProviderSecret} from '../../src/ai/credential.mts';
import {getConfiguration} from '../../src/ai/llm-configuration.mts';
import {capabilitiesFixture, preparedForPreview} from '../../src/ai/agent-configuration/preview.mts';
import {ChatTransport} from '../../src/agent/model/chat-transport.mts';
import {OutputTokenParameter} from '../../src/agent/model/chat-request.mts';
import type {PreviewResponsesWire} from '../../src/agent/model/responses-transport.mts';
import {fixture} from './context-prepare-replay-fixture.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';

const capabilities: ModelCapabilities = {vision: false, tools: true, parallelTools: false, reasoningEfforts: []};
const model = {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null};

test('typed bundled catalog restores provider preparation through the retained SQL owner', async t => {
  const f = await fixture(t), credentials = JsonCredentialStore.fromPath(join(dirname(f.store.contentDirectory()), 'synthetic-credentials.json'));
  await credentials.set('deepseek', 'synthetic-model-boundary');
  const config = await getConfiguration(f.sql, credentials), provider = config.providers.find(value => value.providerId === 'deepseek');
  assert.ok(provider); assert.equal(provider.credentialConfigured, true); assert.equal(provider.protocol, 'openai-compatible');
  await f.sql.run("update llm_provider_configs set enabled=1 where provider_id='deepseek'");
  const resolver = AgentModelResolver.fromAppStore(f.store, credentials);
  const prepared = await resolver.prepare('Writing', {...model, modelId: ' deepseek-v4-pro ', reasoningEffort: 'medium', serviceTier: null});
  assert.deepEqual(prepared.identity(), model); assert.equal(prepared.reasoningEffort(), 'medium');
  await credentials.delete('deepseek');
  await assert.rejects(resolver.prepare('Writing', {...model, reasoningEffort: null, serviceTier: null}), error => error instanceof AgentModelPreparationError && error.kind === 'Credentials');
  assert.deepEqual(prepared.identity(), model);
});

test('prepared Chat uses the existing endpoint factory and closes its actual HTTP client without sending', async () => {
  const prepared = new PreparedAgentModel(model, null, null, 'https://api.deepseek.com/v1/', 60_000n, {kind: 'ApiKey', secret: new ProviderSecret('synthetic-chat-boundary')});
  await using transport = prepared.intoChatTransport(capabilities, OutputTokenParameter.MaxTokens);
  assert.ok(transport instanceof ChatTransport);
  assert.equal(transport.endpoint, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(transport.config.provider_id, 'deepseek'); assert.equal(transport.config.timeout, 60_000n);
  assert.deepEqual(transport.capabilities(), capabilities);
});

test('preparation freezes selection before waiting and retains the caller owner until SQL work finishes', async t => {
  const f = await fixture(t), credentials = JsonCredentialStore.fromPath(join(dirname(f.store.contentDirectory()), 'synthetic-retention.json'));
  await credentials.set('deepseek', 'synthetic-retention');
  await f.sql.run("update llm_provider_configs set enabled=1 where provider_id='deepseek'");
  const resolver = AgentModelResolver.fromAppStore(f.store, credentials), selected = {...model, reasoningEffort: null, serviceTier: null};
  let released = false;
  const retention = new WorkerRetention({async [Symbol.asyncDispose]() {released = true;}}), held = await f.database.raw.acquire();
  let pending: ReturnType<AgentModelResolver['prepareRetained']>;
  try {
    pending = resolver.prepareRetained('Writing', selected, retention);
    selected.modelId = 'changed-after-submission';
    await retention[Symbol.asyncDispose](); assert.equal(released, false);
  } finally {held.release();}
  assert.deepEqual((await pending).identity(), model); assert.equal(released, true);
});

test('failed settings lock keeps the original Settings classification', async t => {
  const f = await fixture(t), credentials = JsonCredentialStore.fromPath(join(dirname(f.store.contentDirectory()), 'unused.json'));
  const resolver = AgentModelResolver.fromAppStore(f.store, credentials); await f.database.close();
  await assert.rejects(resolver.prepare('Writing', {...model, reasoningEffort: null, serviceTier: null}), error => error instanceof AgentModelPreparationError && error.kind === 'Settings');
});

test('the transport factory preserves rejected endpoint and timeout ModelError classifications', () => {
  for (const [url, timeout] of [['https://invalid.example', 60_000n], ['https://api.deepseek.com', 999n]] as const) {
    const prepared = new PreparedAgentModel(model, null, null, url, timeout, {kind: 'ApiKey', secret: new ProviderSecret('synthetic-chat-boundary')});
    assert.throws(() => prepared.intoChatTransport(capabilities, OutputTokenParameter.MaxTokens), error => error instanceof AgentModelPreparationError && error.kind === 'Transport' && error.modelError instanceof ModelError && error.modelError.code === 'InvalidRequest');
  }
});

test('explicit Responses preview uses the canonical model identity and execution mode without invoking its wire', async () => {
  const identity = {providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null}, declared = capabilitiesFixture(identity);
  assert.equal(declared.tools, true); assert.ok(declared.reasoningEfforts.includes('medium')); assert.equal(declared.reasoningEfforts.includes('none'), false);
  const wire: PreviewResponsesWire = {respond: async () => {assert.fail('preparation must not invoke the preview wire');}};
  const prepared = await preparedForPreview(identity, 'medium', null, declared, wire, '10000000-0000-4000-8000-000000000009');
  assert.deepEqual(prepared.identity(), identity); assert.equal(prepared.isChatgpt(), true); assert.deepEqual(prepared.catalogCapabilities, declared);
});
