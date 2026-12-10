/** All nine original core/ai/tests.rs cases, without provider/network execution. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import * as llm from '../../../../src/ai/llm-configuration.mts';
import * as runs from '../../../../src/ai/run-repository.mts';
import * as state from '../../../../src/ai/run-state-repository.mts';
import {saveProviderSettings} from '../../../../src/ai/settings-repository.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {AiRunProgressEventSerde} from '../../../../src/ai/model.wire.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {database, TestDirectory, diagnosticDraft, savedDraft, deepseekDraft, preview, finishRun} from './fixture.mts';
import {insertRun} from '../repository-original/fixture.mts';
const aiError = (kind: AiError['kind']) => (error: unknown) => error instanceof AiError && error.kind === kind;

test('model_routes_prefer_run_then_use_case_then_kind_default', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const configuration = await llm.getConfiguration(db, credentials), openai = configuration.providers.find(p => p.providerId === 'openai'); assert.ok(openai);
    assert.equal(openai.authMode, 'chatgpt-login'); assert.equal(openai.protocol, 'codex-cli');
    await llm.saveRoutes(db, credentials, [{routeKind: 'default', routeId: 'text', selection: {providerId: 'deepseek', modelId: 'deepseek-chat', reasoningEffort: null}},
      {routeKind: 'use_case', routeId: 'source_overview', selection: {providerId: 'qwen', modelId: 'qwen-vl', reasoningEffort: null}}]);
    const selected = await llm.resolveModelSelection(db, 'source_overview', null); assert.deepEqual([selected.providerId, selected.modelId, selected.reasoningEffort], ['qwen', 'qwen-vl', null]);
    assert.equal((await llm.resolveModelSelection(db, 'selection_explanation', null)).modelId, 'deepseek-chat');
    const overridden = await llm.resolveModelSelection(db, 'source_overview', {providerId: 'openai', modelId: 'gpt-5.3-codex', reasoningEffort: 'xhigh'}); assert.equal(overridden.modelId, 'gpt-5.3-codex');
    await db.run("insert into ai_runs\n         (id, task_kind, status, provider_id, model_id, reasoning_effort, pipeline_version,\n          prompt_version, output_schema_version, user_goal, scope_hash, input_item_count,\n          max_input_tokens, max_output_tokens, timeout_ms, cancel_requested, created_at, updated_at)\n         values ('openai-run', 'provider_diagnostic', 'draft', 'openai', 'gpt-5.4', 'high',\n                 'v1', 'v1', 1, '', ?1, 0, 128, 64, 5000, 0, 'now', 'now')", ['a'.repeat(64)]);
  } finally {await db.close();}
});
test('llm_configuration_uses_json_defaults_and_persists_model_routes', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const initial = await llm.getConfiguration(db, credentials), deepseek = initial.providers.find(p => p.providerId === 'deepseek'); assert.ok(deepseek);
    assert.equal(deepseek.usesDefaultBaseUrl, true); assert.equal(deepseek.baseUrl, 'https://api.deepseek.com');
    const qwen = initial.providers.find(p => p.providerId === 'qwen'), openai = initial.providers.find(p => p.providerId === 'openai'); assert.ok(qwen); assert.ok(openai);
    assert.ok(qwen.modelKinds.includes('vision')); assert.ok(openai.modelKinds.includes('vision')); assert.ok(!initial.providers.some(p => p.providerId === 'qwen-embedding'));
    const saved = await llm.saveRoutes(db, credentials, [{routeKind: 'default', routeId: 'vision', selection: {providerId: 'openai', modelId: 'gpt-5.6-sol', reasoningEffort: null}}]);
    assert.equal(saved.defaultModels.find(route => route.routeId === 'vision')?.selection?.modelId, 'gpt-5.6-sol');
    const inherited = await llm.resolveModelSelection(db, 'source_overview', null); assert.deepEqual([inherited.providerId, inherited.modelId], ['openai', 'gpt-5.6-sol']);
  } finally {await db.close();}
});
test('provider_settings_require_credentials_and_allowlisted_urls', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const draft = deepseekDraft(); await assert.rejects(saveProviderSettings(db, credentials, structuredClone(draft)), aiError('CredentialMissing'));
    const secret = `test-${randomUUID()}`; await credentials.set('deepseek', secret); const saved = await saveProviderSettings(db, credentials, draft); assert.equal(saved.enabled, true);
    assert.ok(saved.credentialMask !== null && !saved.credentialMask.includes(secret));
    const row = await db.get("select provider_id || base_url || model_id from ai_provider_settings where provider_id = 'deepseek'"); assert.ok(row); const value = Object.values(row)[0]; assert.equal(typeof value, 'string'); assert.ok(typeof value === 'string'); assert.ok(!value.includes(secret));
    await assert.rejects(saveProviderSettings(db, credentials, {...savedDraft(saved), baseUrl: 'https://example.com'}), aiError('InvalidInput'));
    await assert.rejects(saveProviderSettings(db, credentials, {...savedDraft(saved), modelId: 'deepseek-chat'}), aiError('InvalidInput'));
  } finally {await db.close();}
});
test('scope_preview_is_stable_and_start_requires_exact_confirmation', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const draft = diagnosticDraft('fixture-generation'), first = await preview(db, credentials, draft), second = await preview(db, credentials, draft); assert.equal(first.scopeHash, second.scopeHash);
    await assert.rejects(insertRun(db, credentials, draft), aiError('InvalidInput')); draft.confirmedScopeHash = first.scopeHash;
    const run = await insertRun(db, credentials, draft); assert.equal(run.status, 'queued'); assert.deepEqual(run.scopeItems, []);
  } finally {await db.close();}
});
test('stages_and_cancel_reach_explicit_terminal_states_transactionally', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const draft = diagnosticDraft('fixture-generation'); draft.confirmedScopeHash = (await preview(db, credentials, draft)).scopeHash; const run = await insertRun(db, credentials, draft);
    const stageId = await state.beginStage(db, run.id, 'resolving_scope', run.scopeHash); await state.completeStage(db, stageId, {outputHash: run.scopeHash, inputTokens: null, outputTokens: null, durationMs: 1n});
    const failed = await state.beginStage(db, run.id, 'generating', run.scopeHash); await state.failStage(db, failed, 'rate_limited', 'provider attempt 失败', 2n);
    const retry = await state.beginStage(db, run.id, 'generating', run.scopeHash); await state.completeStage(db, retry, {outputHash: run.scopeHash, inputTokens: 2n, outputTokens: 1n, durationMs: 1n});
    assert.equal(await state.requestCancel(db, run.id), true); await assert.rejects(state.beginStage(db, run.id, 'retrieving', null), aiError('Canceled'));
    await finishRun(db, run.id, 'canceled', 'canceled', 'AI 运行已取消', null); const canceled = await runs.getRun(db, run.id);
    assert.equal(canceled.status, 'canceled'); assert.equal(canceled.cancelRequested, true); const attempts = canceled.stages.filter(stage => stage.stageKind === 'generating'); assert.equal(attempts.length, 2);
    assert.deepEqual([attempts[0]?.attempt, attempts[0]?.status], [1n, 'failed']); assert.deepEqual([attempts[1]?.attempt, attempts[1]?.status], [2n, 'succeeded']);
  } finally {await db.close();}
});
test('cloud_run_requires_current_consent_after_preview', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    await credentials.set('deepseek', `test-${randomUUID()}`); await saveProviderSettings(db, credentials, deepseekDraft());
    const draft = diagnosticDraft('deepseek'); draft.confirmedScopeHash = (await preview(db, credentials, draft)).scopeHash;
    await assert.rejects(insertRun(db, credentials, draft), aiError('InvalidInput')); draft.cloudConsentVersion = 'ai-cloud-consent-v1';
    assert.notEqual((await insertRun(db, credentials, draft)).cloudConsentedAt, null);
  } finally {await db.close();}
});
test('fixture_pipeline_records_every_stage_and_normalized_usage', async () => {
  const db = await database(); await using directory = await TestDirectory.new(); const credentials = directory.credentials(); try {
    const draft = diagnosticDraft('fixture-generation'); draft.confirmedScopeHash = (await preview(db, credentials, draft)).scopeHash; const run = await insertRun(db, credentials, draft); let inputHash = run.scopeHash;
    for (const kind of ['resolving_scope', 'retrieving', 'extracting_evidence', 'generating', 'validating']) {
      const stage = await state.beginStage(db, run.id, kind, inputHash); inputHash = kind.padEnd(64, '0');
      await state.completeStage(db, stage, {outputHash: inputHash, inputTokens: 12n, outputTokens: 8n, durationMs: 1n});
    }
    await finishRun(db, run.id, 'partial', 'candidate_pipeline_pending', '业务候选管线尚未接入', [12n, 8n, 0n, 12n]);
    const completed = await runs.getRun(db, run.id); assert.equal(completed.stages.length, 5); assert.ok(completed.stages.every(stage => stage.status === 'succeeded'));
    assert.deepEqual([completed.inputTokens, completed.outputTokens], [12n, 8n]);
  } finally {await db.close();}
});
test('runtime_secret_is_confined_to_the_credential_file', async () => {
  await using directory = await TestDirectory.new(); const databasePath = join(directory.path, 'runtime.sqlite3'), db = await openFixtureConnection(databasePath); await migrate(db);
  const credentials = directory.credentials(), secret = `secret-${randomUUID()}`; try {
    await credentials.set('deepseek', secret); await saveProviderSettings(db, credentials, deepseekDraft());
    const draft = diagnosticDraft('deepseek'); draft.confirmedScopeHash = (await preview(db, credentials, draft)).scopeHash; draft.cloudConsentVersion = 'ai-cloud-consent-v1'; await insertRun(db, credentials, draft);
  } finally {await db.close();}
  for (const entry of await readdir(directory.path)) {if (entry === 'credentials.json') continue; const bytes = await readFile(join(directory.path, entry)); assert.equal(bytes.includes(Buffer.from(secret)), false);}
});
test('progress_event_uses_monotonic_sequence_ipc_shape', () => {
  assert.deepEqual(writeShape(AiRunProgressEventSerde.shape, {runId: 'run-1', sequence: 3n}), {runId: 'run-1', sequence: 3n});
});
