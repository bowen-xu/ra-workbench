/** All four original agent_configuration/tests/context_metadata.rs cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AgentHost} from '../../../../src/ai/agent-configuration.mts';
import {CLIENT_VERSION} from '../../../../src/ai/codex-model-catalog/index.mts';
import {cachedExactContextWindow} from '../../../../src/ai/model-metadata.mts';
import {executionProfile, AgentExecutionMode} from '../../../../src/agent/execution-profile.mts';
import {SqliteContextPolicy} from '../../../../src/agent/repository/context-policy.mts';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {json, object} from '../provider-original/fixture.mts';
import {fixture, selection, UnavailableChatGpt, CatalogAuth, cachedCatalog, preparationError, submission, storeFixture, persistSubmission, savedPolicy} from './fixture.mts';

test('preparation_freezes_exact_model_window_and_does_not_fetch_missing_metadata', async t => {
  const f = await fixture(); t.after(() => f.close()); const cache = join(f.directory, 'models.json'); f.resolver.contextMetadata = cache;
  assert.equal((await f.resolver.prepare(AgentHost.Writing, null)).contextWindowTokens(), null);
  const catalog = (tokens: bigint) => ({deepseek: {models: {'global-model': {limit: {context: tokens}}}}});
  await writeFile(cache, json(catalog(128000n))); const frozen = await f.resolver.prepare(AgentHost.Writing, null); assert.equal(frozen.contextWindowTokens(), 128000n);
  await writeFile(cache, json(catalog(256000n))); assert.equal(frozen.contextWindowTokens(), 128000n);
  assert.equal((await f.resolver.prepare(AgentHost.Writing, null)).contextWindowTokens(), 256000n);
  assert.equal((await f.resolver.prepare(AgentHost.Writing, selection('deepseek', 'global-model-2026-10-09'))).contextWindowTokens(), null);
  await writeFile(cache, 'malformed'); assert.equal((await f.resolver.prepare(AgentHost.Writing, null)).contextWindowTokens(), null);
});
test('cached_execution_limits_reject_ambiguous_provider_aliases_and_unknown_revisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-model-metadata-original-')); t.after(() => rm(directory, {recursive: true, force: true})); const path = join(directory, 'models.json');
  await writeFile(path, json({alibaba: {models: {qwen: {limit: {context: 128000n}}}}, 'alibaba-cn': {models: {qwen: {limit: {context: 256000n}}}}}));
  let model: ModelIdentity = {providerId: 'qwen', modelId: 'qwen', revision: null}; assert.equal(await cachedExactContextWindow(path, model), null);
  await writeFile(path, json({alibaba: {models: {qwen: {limit: {context: 128000n}}}}})); assert.equal((await cachedExactContextWindow(path, model))?.tokens, 128000n);
  model = {...model, revision: 'unverified'}; assert.equal(await cachedExactContextWindow(path, model), null);
  model = {...model, revision: null, providerId: 'openai'}; assert.equal(await cachedExactContextWindow(path, model), null);
});
test('catalog_authentication_failure_keeps_the_native_credential_error_class', async t => {
  const f = await fixture(); t.after(() => f.close()); const source = new UnavailableChatGpt(); f.resolver.chatgpt = source;
  f.resolver.codexCatalog = cachedCatalog(source, join(f.directory, 'cache'), join(f.directory, 'overrides.json'));
  await assert.rejects(f.resolver.prepare(AgentHost.Writing, selection('openai', 'gpt-5.6-terra')), preparationError('Credentials'));
});
test('account_catalog_prepares_new_ids_and_restores_the_admitted_budget_after_refresh', async t => {
  const f = await fixture(); t.after(() => f.close()); const source = new CatalogAuth(), lease = await source.acquire();
  const directory = join(f.directory, 'codex-cache'); await mkdir(directory); const cachePath = join(directory, `${lease.scopeId()}.json`);
  const catalog = (window: bigint, percent: number, trigger: bigint, truncation: JsonValue): JsonValue => ({schema_version: 2n, client_version: CLIENT_VERSION,
    fetched_at: BigInt(Math.floor(Date.now() / 1000)), etag: null, models: [{slug: 'new-account-model', display_name: 'Account model', visibility: 'list', context_window: window,
      max_context_window: 1050000n, effective_context_window_percent: percent, auto_compact_token_limit: trigger, truncation_policy: truncation,
      input_modalities: ['text', 'image'], supported_reasoning_levels: [{effort: 'medium'}]}]});
  const originalPolicy = {mode: 'tokens', limit: 10000n}, newPolicy = {mode: 'bytes', limit: 20000n};
  await writeFile(cachePath, json(catalog(272000n, 95, 240000n, originalPolicy))); f.resolver.chatgpt = source;
  f.resolver.codexCatalog = cachedCatalog(source, directory, join(f.directory, 'overrides.json'));
  const prepared = await f.resolver.prepare(AgentHost.Writing, selection('openai', 'new-account-model'));
  assert.equal(prepared.contextWindowTokens(), 272000n); assert.deepEqual(prepared.catalogBudget(), [95, 240000n]); assert.deepEqual(prepared.catalogTruncationPolicy(), originalPolicy);
  const frozenWindow = prepared.contextWindowTokens(); await writeFile(cachePath, json(catalog(500000n, 90, 400000n, newPolicy))); assert.equal(prepared.contextWindowTokens(), frozenWindow);
  const latest = await f.resolver.prepare(AgentHost.Writing, selection('openai', 'new-account-model'));
  assert.equal(latest.contextWindowTokens(), 500000n); assert.deepEqual(latest.catalogBudget(), [90, 400000n]); assert.deepEqual(latest.catalogTruncationPolicy(), newPolicy);
  await assert.rejects(f.resolver.prepare(AgentHost.Writing, selection('openai', 'invented-model')));
  const {db, store} = await storeFixture(f.directory); t.after(() => db.close());
  const record = submission(prepared.identity(), null, null, 'fixture'); await persistSubmission(store, record, 'catalog fixture');
  const profile = executionProfile(record.input.model, AgentExecutionMode.ChatGptDefault), transport = await profile.transport(store, record, prepared);
  assert.deepEqual(transport.toolOutputPolicy(), {Tokens: 10000n}); assert.deepEqual(transport.capabilities().reasoningEfforts, ['medium']);
  assert.equal(transport.capabilities().vision, false, 'writing host remains text-only'); await transport.prepareContextPolicy();
  const reopened = await profile.transport(store, record, latest); assert.deepEqual(reopened.toolOutputPolicy(), {Tokens: 10000n}); await reopened.prepareContextPolicy();
  const {encoded, policy} = await savedPolicy(store, record.turn_id); assert.deepEqual(policy.tool_truncation_policy, originalPolicy); const budget = policy.budget; assert.ok(budget);
  assert.equal(budget.context_window_tokens, 272000n); assert.equal(budget.effective_percent, 95); assert.equal(budget.configured_trigger_tokens, 240000n);
  // Old persisted policy deliberately omits truncation. A new catalog must not
  // retrofit it into this already admitted turn's original policy identity.
  const old = {...object(decodeJsonValue(Buffer.from(encoded)))}; delete old.tool_truncation_policy;
  const oldRecord = {...record, request_id: randomUUID(), turn_id: randomUUID(), context_snapshot_id: randomUUID()};
  const connection = store.sharedAgentConnection(), guard = await connection.lock();
  try {
    await guard.raw.run('insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,?5)', [oldRecord.conversation_id, oldRecord.request_id, oldRecord.turn_id, oldRecord.context_snapshot_id, new TextDecoder().decode(SubmissionInputSerde.encode(oldRecord.input))]);
    await guard.raw.run('insert into agent_context_policies(turn_id,policy_json) values(?1,?2)', [oldRecord.turn_id, json(old)]);
  } finally {await guard.close();}
  const current = await f.resolver.prepare(AgentHost.Writing, selection('openai', 'new-account-model'));
  const oldTransport = await profile.transport(store, oldRecord, current); assert.equal(oldTransport.toolOutputPolicy(), null); await oldTransport.prepareContextPolicy();
  const saved = await SqliteContextPolicy.restored(connection, oldRecord); assert.ok(saved); assert.equal(saved.tool_truncation_policy, null);
});
