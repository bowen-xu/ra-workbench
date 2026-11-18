/** Full original six host/provider iterations with real factories and policy SQL. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentHost} from '../../../../src/ai/agent-configuration.mts';
import {AgentExecutionMode, executionProfileForHost} from '../../../../src/agent/execution-profile.mts';
import {validate as validateFrozenPolicy, tokenBudgetPolicy} from '../../../../src/agent/repository/context-policy.mts';
import {ModelError} from '@research-assistant/agent-core/model';
import {token_budget} from '@research-assistant/agent-core/context';
import {fixture, selection, UnavailableChatGpt, storeFixture, submission, persistSubmission, savedPolicy} from './fixture.mts';

test('host_profiles_freeze_v2_for_chatgpt_and_text_for_chat_without_auth_io', async t => {
  const f = await fixture(); t.after(() => f.close()); const source = new UnavailableChatGpt(); f.resolver.chatgpt = source;
  const {db, store} = await storeFixture(f.directory); t.after(() => db.close());
  for (const host of [AgentHost.Writing, AgentHost.Notes, AgentHost.Reading]) {
    for (const [provider, model, mode, kind] of [['openai', 'gpt-5.6-terra', AgentExecutionMode.ChatGptDefault, 'remote_opaque'], ['deepseek', 'deepseek-v4-pro', AgentExecutionMode.DeepSeekNonThinking, 'text_summary']] as const) {
      const prepared = await f.resolver.prepare(host, selection(provider, model)), identity = structuredClone(prepared.identity());
      let profile = executionProfileForHost(identity, mode, host);
      if (kind === 'text_summary') profile = profile.withCompactPrompt(identity, 'frozen model summary policy');
      else assert.throws(() => profile.clone().withCompactPrompt(identity, 'must not reach opaque path'));
      const record = submission(identity, prepared.reasoningEffort(), prepared.serviceTier(), '/compact');
      const transport = await profile.transport(store, record, prepared);
      if (kind === 'text_summary') profile = profile.withCompactPrompt(identity, 'changed after transport composition');
      const strategy = profile.compactionStrategy(transport);
      if (kind === 'text_summary') assert.equal(strategy.textCompactionPrompt(), 'frozen model summary policy');
      assert.deepEqual(strategy.binding().model, identity); assert.equal(strategy.binding().kind, kind);
      const preparedStrategy = transport.preparedCompactionStrategy(); assert.ok(preparedStrategy); assert.deepEqual(preparedStrategy.binding(), strategy.binding());
      if (kind === 'remote_opaque') assert.equal(strategy, preparedStrategy);
      assert.equal(transport.supportsCompactionKind(kind), true); assert.equal(strategy.retentionPolicy(), kind === 'remote_opaque' ? 'recentUserMessages' : 'recentUserText');
      assert.equal(transport.tokenBudgetPolicy(), null);
      const settings = {...token_budget.defaultTokenBudgetSettings(), reminder_threshold_tokens: 1234n, guidance_message: ' preserve anchors ', auto_compact_fallback_prompt: '  finish current tool  ', auto_compact_fallback_buffer_tokens: 200n};
      const resetProfile = profile.withTokenBudgetSettings(identity, settings);
      const next = await f.resolver.prepare(host, selection(provider, model)), resetTransport = await resetProfile.transport(store, record, next), runtimePolicy = resetTransport.tokenBudgetPolicy(); assert.ok(runtimePolicy);
      assert.equal(runtimePolicy.settings().reminder_threshold_tokens, 1234n); assert.equal(runtimePolicy.settings().guidance_message, ' preserve anchors ');
      assert.equal(runtimePolicy.settings().auto_compact_fallback_prompt, 'finish current tool'); assert.equal(runtimePolicy.fallbackBufferTokens(), 200n);
      const changedProfile = resetProfile.clone().withTokenBudgetSettings(identity, {...token_budget.defaultTokenBudgetSettings(), reminder_threshold_tokens: 4321n});
      const reset = resetProfile.compactionStrategy(resetTransport); assert.equal(reset.binding().kind, 'reset_window'); assert.deepEqual(reset.binding().model, identity);
      assert.equal(reset.retentionPolicy(), 'resetWindow'); assert.equal(reset.textCompactionPrompt(), null);
      assert.equal(await resetTransport.preTurnCompaction(randomUUID(), identity, 18446744073709551615n), null);
      await persistSubmission(store, record, 'reset fixture');
      await resetTransport.prepareContextPolicy(); await resetTransport.prepareContextPolicy();
      const {policy: frozen} = await savedPolicy(store, record.turn_id); validateFrozenPolicy(frozen);
      assert.deepEqual(frozen.binding, reset.binding()); assert.equal(frozen.compact_prompt, null);
      const frozenPolicy = tokenBudgetPolicy(frozen); assert.ok(frozenPolicy); assert.deepEqual(frozenPolicy.settings(), runtimePolicy.settings());
      const changed = await f.resolver.prepare(host, selection(provider, model)), changedTransport = await changedProfile.transport(store, record, changed);
      await assert.rejects(changedTransport.prepareContextPolicy(), error => error instanceof ModelError && error.code === 'InvalidRequest');
      assert.equal(resetTransport.tokenBudgetPolicy()?.settings().reminder_threshold_tokens, 1234n);
      await assert.rejects(transport.prepareContextPolicy(), error => error instanceof ModelError && error.code === 'InvalidRequest');
    }
  }
  assert.equal(source.calls, 0);
});
