import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { AgentHost, AgentModelPreparationError, AgentModelResolver } from '../../src/ai/agent-configuration.mts';
import { JsonCredentialStore, ProviderSecret } from '../../src/ai/credential.mts';
import { AiError } from '../../src/ai/error.mts';
import { fetchModels, getConfiguration, resolveGeminiReasoningProfile, saveProvider, saveRoutes } from '../../src/ai/llm-configuration.mts';
import { OutputTokenParameter, encode as encodeChatRequest, resolveGeminiWireReasoningEffort } from '../../src/agent/model/chat-request.mts';
import { ChatDecoder } from '../../src/agent/model/chat-decoder.mts';
import { executionProfile, AgentExecutionMode, resolveMaxOutputTokens } from '../../src/agent/execution-profile.mts';
import { providerLimitsPathForMetadataCache } from '../../src/ai/model-metadata.mts';
import { SqliteSubmissionStore } from '../../src/agent/repository/submissions.mts';
import { AppStore } from '../../src/storage/app-store.mts';
import { ResponseAssembler } from '@research-assistant/agent-core/model';
import { NativeItemData } from '@research-assistant/agent-core/protocol';
import { ResponsesContinuation } from '../../src/agent/model/responses-continuation.mts';
import {
  OutboundHttpClient,
  describeOutboundError,
  invalidateSystemProxyCache,
  isOutboundTimeoutError,
  parseMacOsScutilProxy,
  parseWindowsRegProxy,
  readEnvProxy,
  selectProxyUriForUrl,
  shouldBypassProxy,
} from '../../src/ai/provider/system-proxy.mts';
import { Database } from '../../src/data-interface/database.mts';
import { migrate } from '../../src/storage/testing-migrations.mts';
import { openFixtureConnection } from '../original/agent/sqlite-fixture-owner.mts';
import { migrateThrough } from '../original/storage-migration-fixture.mts';

test('migration 3 -> 4 upgrade, cold reopen, and OpenAI Platform API-Key Responses / Chat transport decoupling', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'llm-transport-decoupling-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'upgrade.sqlite');
  const credentials = JsonCredentialStore.fromPath(join(dir, 'credentials.json'));

  // 1. Deploy at migration version 3, then upgrade to 4 + cold reopen
  let db = await openFixtureConnection(dbPath);
  await migrateThrough(db, 3);
  await db.run(
    "insert into llm_provider_configs (provider_id, enabled, base_url, timeout_ms, updated_at) values ('openai', 1, '', 60000, 'now') on conflict(provider_id) do update set enabled = 1, base_url = ''",
  );
  await db.close();

  db = await openFixtureConnection(dbPath);
  await migrate(db);
  await db.close();

  db = await openFixtureConnection(dbPath);
  t.after(async () => {
    if (db.open) await db.close();
  });
  await migrate(db);

  // 2. Verify built-in providers include Gemini API alongside existing providers
  const initial = await getConfiguration(db, credentials);
  assert.deepEqual(
    initial.providers.map(p => p.providerId),
    ['deepseek', 'qwen', 'openai', 'gemini'],
  );
  const initialOpenAi = initial.providers.find(p => p.providerId === 'openai')!;
  assert.equal(initialOpenAi.authMode, 'chatgpt-login');
  assert.equal(initialOpenAi.protocol, 'codex-cli');

  // 3. Reject invalid (authMode, protocol) pairings
  await assert.rejects(
    saveProvider(db, credentials, {
      providerId: 'openai',
      enabled: false,
      baseUrl: '',
      timeoutMs: 60000n,
      authMode: 'api-key',
      protocol: 'codex-cli',
    }),
    err => err instanceof AiError && err.kind === 'InvalidInput',
  );
  await assert.rejects(
    saveProvider(db, credentials, {
      providerId: 'deepseek',
      enabled: false,
      baseUrl: '',
      timeoutMs: 60000n,
      authMode: 'chatgpt-login',
      protocol: 'codex-cli',
    }),
    err => err instanceof AiError && err.kind === 'InvalidInput',
  );

  // 4. Configure OpenAI with Platform API Key + Responses API ('openai-responses')
  await credentials.set('openai', 'sk-test-openai-responses-key');
  const responsesCfg = await saveProvider(db, credentials, {
    providerId: 'openai',
    enabled: true,
    baseUrl: '',
    timeoutMs: 45000n,
    authMode: 'api-key',
    protocol: 'openai-responses',
  });
  const openAiResponses = responsesCfg.providers.find(p => p.providerId === 'openai')!;
  assert.equal(openAiResponses.authMode, 'api-key');
  assert.equal(openAiResponses.protocol, 'openai-responses');
  assert.equal(openAiResponses.baseUrl, 'https://api.openai.com/v1');
  assert.equal(openAiResponses.credentialConfigured, true);

  await db.run(
    "insert into llm_model_routes (route_kind, route_id, model_kind, provider_id, model_id, reasoning_effort, updated_at) values ('default', 'text', 'text', 'openai', 'gpt-5-mini', 'medium', 'now') on conflict(route_kind, route_id) do update set provider_id = 'openai', model_id = 'gpt-5-mini', reasoning_effort = 'medium'",
  );

  const resolver = new AgentModelResolver(Database.forCompatibilityFixture(db), credentials);
  const preparedResponses = await resolver.prepare(AgentHost.General, null);
  assert.equal(preparedResponses.isChatgpt(), false);
  assert.equal(preparedResponses.usesResponsesProtocol(), true);
  assert.equal(preparedResponses.transportProtocol, 'openai-responses');

  const receipts = ResponsesContinuation.new(randomUUID(), preparedResponses.identity(), 16384n);
  const transport = preparedResponses.intoResponsesTransport(
    {
      vision: true,
      tools: true,
      parallelTools: true,
      reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    },
    receipts,
  );
  t.after(async () => {
    await transport[Symbol.asyncDispose]();
  });
  assert.equal(transport.kind, 'Platform');
  assert.equal(transport.endpoint, 'https://api.openai.com/v1/responses');
  assert.equal(isNilUuid(transport.config.credential_scope_id), false);
  assert.throws(
    () =>
      preparedResponses.intoChatTransport(
        { vision: false, tools: true, parallelTools: true, reasoningEfforts: ['medium'] },
        OutputTokenParameter.MaxTokens,
      ),
    err => err instanceof AgentModelPreparationError && err.kind === 'UnsupportedProtocol',
  );

  // 5. Switch OpenAI to API Key + Chat Completions ('openai-chat')
  await saveProvider(db, credentials, {
    providerId: 'openai',
    enabled: true,
    baseUrl: '',
    timeoutMs: 45000n,
    authMode: 'api-key',
    protocol: 'openai-chat',
  });
  const preparedChat = await resolver.prepare(AgentHost.General, null);
  assert.equal(preparedChat.isChatgpt(), false);
  assert.equal(preparedChat.usesResponsesProtocol(), false);
  assert.equal(preparedChat.transportProtocol, 'openai-chat');
  const chatTransport = preparedChat.intoChatTransport(
    { vision: false, tools: true, parallelTools: true, reasoningEfforts: ['medium'] },
    OutputTokenParameter.MaxTokens,
  );
  t.after(async () => {
    await chatTransport[Symbol.asyncDispose]();
  });
});

test('migration 4 -> 5 upgrade, cold reopen, Gemini API configuration, and thought_signature multi-turn replay', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gemini-provider-upgrade-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'gemini-upgrade.sqlite');
  const credentials = JsonCredentialStore.fromPath(join(dir, 'credentials.json'));

  // 1. Deploy at migration version 4, seed existing provider & ai_runs row, upgrade to 5 + cold reopen
  let db = await openFixtureConnection(dbPath);
  await migrateThrough(db, 4);
  await db.run(
    "insert into ai_runs (id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms, cancel_requested, created_at, updated_at) values ('pre-upgrade-run', 'provider_diagnostic', 'draft', 'openai', 'gpt-5', 'v1', 'v1', 1, '', ?1, 0, 128, 64, 5000, 0, 'now', 'now')",
    ['b'.repeat(64)],
  );
  await db.close();

  db = await openFixtureConnection(dbPath);
  await migrate(db);
  await db.close();

  db = await openFixtureConnection(dbPath);
  t.after(async () => {
    if (db.open) await db.close();
  });
  await migrate(db);

  const fkViolations = await db.all('pragma foreign_key_check');
  assert.deepEqual(fkViolations, []);

  // Verify ai_runs FK accepts 'gemini' after Migration 5
  await db.run(
    "insert into ai_runs (id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version, output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens, max_output_tokens, timeout_ms, cancel_requested, created_at, updated_at) values ('gemini-run', 'provider_diagnostic', 'draft', 'gemini', 'gemini-2.5-pro', 'v1', 'v1', 1, '', ?1, 0, 128, 64, 5000, 0, 'now', 'now')",
    ['c'.repeat(64)],
  );

  // 2. Configure Gemini API credential, Base URL validation, model prefix normalization, and route
  await credentials.set('gemini', 'AIzaSyTestGeminiApiKey123456');
  const savedCfg = await saveProvider(db, credentials, {
    providerId: 'gemini',
    enabled: true,
    baseUrl: '',
    timeoutMs: 120000n,
  });
  const geminiCfg = savedCfg.providers.find(p => p.providerId === 'gemini')!;
  assert.equal(geminiCfg.enabled, true);
  assert.equal(geminiCfg.authMode, 'api-key');
  assert.equal(geminiCfg.protocol, 'openai-compatible');
  assert.equal(geminiCfg.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(geminiCfg.credentialConfigured, true);

  await db.run(
    "insert into llm_model_routes (route_kind, route_id, model_kind, provider_id, model_id, reasoning_effort, updated_at) values ('default', 'text', 'text', 'gemini', 'models/gemini-2.5-pro', 'high', 'now') on conflict(route_kind, route_id) do update set provider_id = 'gemini', model_id = 'models/gemini-2.5-pro', reasoning_effort = 'high'",
  );

  const resolver = new AgentModelResolver(Database.forCompatibilityFixture(db), credentials);
  const preparedGemini = await resolver.prepare(AgentHost.General, null);
  assert.equal(preparedGemini.identity().providerId, 'gemini');
  assert.equal(preparedGemini.identity().modelId, 'gemini-2.5-pro');
  assert.equal(preparedGemini.reasoningEffort(), 'high');
  assert.equal(preparedGemini.usesResponsesProtocol(), false);

  const profile = executionProfile(preparedGemini.identity(), AgentExecutionMode.ChatGptDefault);
  assert.equal(profile.max_output_tokens, 65536);
  assert.equal(profile.limits.response.textBytes, 524288n);
  assert.equal(profile.limits.response.argumentBytes, 524288n);

  const geminiTransport = preparedGemini.intoChatTransport(
    profile.capabilities,
    OutputTokenParameter.MaxTokens,
  );
  t.after(async () => {
    await geminiTransport[Symbol.asyncDispose]();
  });
  assert.equal(
    geminiTransport.endpoint,
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  );

  // 3. Verify Gemini SSE decoding (missing tool_call index, finish_reason="stop" with tool_calls, and extra_content.google.thought_signature)
  const decoder = ChatDecoder.new('gemini', 16n, 65536n);
  const assembler = ResponseAssembler.new({
    textBytes: 262144n,
    argumentBytes: 262144n,
    toolCalls: 16n,
  });

  const chunk1 = JSON.stringify({
    id: 'gemini-stream-1',
    object: 'chat.completion.chunk',
    model: 'models/gemini-3-pro-preview',
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              id: 'function-call-9001',
              type: 'function',
              function: {
                name: 'research_list_sources',
                arguments: '{"limit":10}',
              },
              extra_content: {
                google: {
                  thought_signature: 'CvcQAdHN2OekY10ClPFkYA==',
                },
              },
            },
          ],
        },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 45 },
  });

  for (const event of decoder.decode(chunk1)) {
    assembler.push(event);
  }
  for (const event of decoder.decode('[DONE]')) {
    assembler.push(event);
  }

  const completedItems = assembler.completedItems();
  const response = assembler.finish();
  assert.equal(response.toolCalls.length, 1);
  assert.equal(response.toolCalls[0]!.name, 'research_list_sources');
  assert.equal(completedItems.length, 1);
  assert.ok(completedItems[0]!.native !== null);

  // Simulate SQLite providerDataJson persistence round-trip
  const persistedJson = NativeItemData.fromWire(completedItems[0]!.native!).toJson();
  const restoredNative = NativeItemData.fromJson(persistedJson).toWire();

  // 4. Verify follow-up ChatRequest omits parallel_tool_calls and replays extra_content.google.thought_signature
  const encodedBody = encodeChatRequest(
    {
      requestId: randomUUID(),
      model: { providerId: 'gemini', modelId: 'models/gemini-3-pro-preview', revision: null },
      messages: [
        { kind: 'user', content: [{ kind: 'text', text: 'List bound sources' }], sourceItemId: null },
        {
          kind: 'canonicalOutput',
          item: {
            canonicalItemId: randomUUID(),
            normalized: completedItems[0]!.normalized,
            native: restoredNative,
          },
        },
        {
          kind: 'toolResult',
          callId: 'function-call-9001',
          content: '{"sources":[]}',
          isError: false,
        },
      ],
      tools: [
        {
          name: 'research_list_sources',
          namespace: null,
          description: 'List sources',
          parameters: { type: 'object', properties: {} },
        },
      ],
      maxOutputTokens: 16384,
      parallelToolCalls: true,
      reasoningEffort: 'high',
      capturedHistory: null,
    },
    profile.capabilities,
    OutputTokenParameter.MaxTokens,
  );

  assert.equal(encodedBody.model, 'gemini-3-pro-preview');
  assert.equal(Object.hasOwn(encodedBody, 'parallel_tool_calls'), false);
  const encodedMessages = encodedBody.messages as Record<string, unknown>[];
  const assistantMsg = encodedMessages[1]!;
  const assistantToolCalls = assistantMsg.tool_calls as Record<string, unknown>[];
  assert.deepEqual(assistantToolCalls[0]!.extra_content, {
    google: {
      thought_signature: 'CvcQAdHN2OekY10ClPFkYA==',
    },
  });
});

test('OS system proxy & environment proxy resolution bypasses loopback/exceptions and routes external LLM traffic without TUN', () => {
  const macSample = `<dictionary> {
  ExceptionsList : <array> {
    0 : *zhihu.com
    1 : localhost
    2 : *.local
    3 : 127.*
    4 : 192.168.*
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}`;
  const macCfg = parseMacOsScutilProxy(macSample);
  assert.equal(macCfg.httpProxy, 'http://127.0.0.1:7890');
  assert.equal(macCfg.httpsProxy, 'http://127.0.0.1:7890');
  assert.equal(
    selectProxyUriForUrl(new URL('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'), macCfg),
    'http://127.0.0.1:7890',
  );
  assert.equal(
    selectProxyUriForUrl(new URL('https://chatgpt.com/backend-api/codex/responses'), macCfg),
    'http://127.0.0.1:7890',
  );
  assert.equal(selectProxyUriForUrl(new URL('http://127.0.0.1:5178/local-service'), macCfg), null);
  assert.equal(selectProxyUriForUrl(new URL('https://www.zhihu.com/question/1'), macCfg), null);
  assert.equal(selectProxyUriForUrl(new URL('http://192.168.1.10:8080/api'), macCfg), null);
  assert.equal(shouldBypassProxy(new URL('https://agent-preview.invalid/responses'), macCfg.bypassRules), true);

  const winSample = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7897
    ProxyOverride    REG_SZ    localhost;127.*;*.internal;<local>
`;
  const winCfg = parseWindowsRegProxy(winSample);
  assert.equal(winCfg.httpsProxy, 'http://127.0.0.1:7897');
  assert.equal(selectProxyUriForUrl(new URL('https://api.openai.com/v1/responses'), winCfg), 'http://127.0.0.1:7897');
  assert.equal(selectProxyUriForUrl(new URL('http://intranet/health'), winCfg), null);

  const envCfg = readEnvProxy({
    HTTPS_PROXY: '127.0.0.1:10809',
    NO_PROXY: '.corp.example.com,localhost',
  });
  assert.ok(envCfg !== null);
  assert.equal(envCfg.httpsProxy, 'http://127.0.0.1:10809');
  assert.equal(selectProxyUriForUrl(new URL('https://api.corp.example.com/v1'), envCfg), null);
  assert.equal(selectProxyUriForUrl(new URL('https://generativelanguage.googleapis.com/v1beta/models'), envCfg), 'http://127.0.0.1:10809');
});

test('Gemini reasoning effort profiles, route validation, and wire-level safeguards cover Gemini 4/3/2.5 and Gemma 4', async t => {
  // 1. Generic family/version/headroom-based reasoning profile derivation (no single-model whitelists)
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-4-hydrogen', true, 65536n), {
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-4-neon', true, 65536n), {
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-4-carbon', true, 32768n), {
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-3.8-flash', true, 65536n), {
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-3.1-pro-preview', true, 65536n), {
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-3.5-flash-lite', true, 65536n), {
    supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'minimal',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-2.5-flash', true, 65536n), {
    supportedReasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-2.5-pro', true, 65536n), {
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemma-4-31b-it', true, 32768n), {
    supportedReasoningEfforts: ['minimal', 'high'],
    defaultReasoningEffort: 'high',
  });
  assert.deepEqual(resolveGeminiReasoningProfile('gemini-3.5-transcribe', false, 32768n), {
    supportedReasoningEfforts: [],
    defaultReasoningEffort: null,
  });

  // 2. Wire-level safeguard omits incompatible legacy efforts (e.g. "none" on Gemini 4 / 3 Pro / Gemma 4) and maps "max" -> "high"
  assert.equal(resolveGeminiWireReasoningEffort('gemini-4-hydrogen', 'xhigh'), 'xhigh');
  assert.equal(resolveGeminiWireReasoningEffort('  MODELS/gemini-4-hydrogen ', 'xhigh'), 'xhigh');
  assert.equal(resolveGeminiWireReasoningEffort('gemini-4-hydrogen', 'none'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemini-4-hydrogen', 'minimal'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemini-4-hydrogen', 'max'), 'high');
  assert.equal(resolveGeminiWireReasoningEffort('gemini-3.1-pro-preview', 'none'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemini-3.8-flash', 'minimal'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemini-3.5-flash-lite', 'minimal'), 'minimal');
  assert.equal(resolveGeminiWireReasoningEffort('gemini-2.5-flash', 'none'), 'none');
  assert.equal(resolveGeminiWireReasoningEffort('gemini-2.5-flash', 'minimal'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemini-2.5-pro', 'none'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemma-4-31b-it', 'minimal'), 'minimal');
  assert.equal(resolveGeminiWireReasoningEffort('gemma-4-31b-it', 'high'), 'high');
  assert.equal(resolveGeminiWireReasoningEffort('gemma-4-31b-it', 'low'), null);
  assert.equal(resolveGeminiWireReasoningEffort('gemma-4-31b-it', 'none'), null);

  // Verify encodeChatRequest applies the wire safeguard and accepts "minimal" in executionProfile capabilities
  const profile = executionProfile({ providerId: 'gemini', modelId: 'gemini-4-hydrogen', revision: null }, AgentExecutionMode.ChatGptDefault);
  assert.ok(profile.capabilities.reasoningEfforts.includes('minimal'));
  assert.ok(profile.capabilities.reasoningEfforts.includes('xhigh'));

  const sanitizedBody = encodeChatRequest(
    {
      requestId: randomUUID(),
      model: { providerId: 'gemini', modelId: 'gemini-4-hydrogen', revision: null },
      messages: [{ kind: 'user', content: [{ kind: 'text', text: 'Ping' }], sourceItemId: null }],
      tools: [],
      maxOutputTokens: 4096,
      parallelToolCalls: false,
      reasoningEffort: 'none',
      capturedHistory: null,
    },
    profile.capabilities,
    OutputTokenParameter.MaxTokens,
  );
  assert.equal(Object.hasOwn(sanitizedBody, 'reasoning_effort'), false);

  const xhighBody = encodeChatRequest(
    {
      requestId: randomUUID(),
      model: { providerId: 'gemini', modelId: 'gemini-4-hydrogen', revision: null },
      messages: [{ kind: 'user', content: [{ kind: 'text', text: 'Ping' }], sourceItemId: null }],
      tools: [],
      maxOutputTokens: 4096,
      parallelToolCalls: false,
      reasoningEffort: 'xhigh',
      capturedHistory: null,
    },
    profile.capabilities,
    OutputTokenParameter.MaxTokens,
  );
  assert.equal(xhighBody.reasoning_effort, 'xhigh');

  // 3. saveRoutes accepts "minimal" and "xhigh" for Gemini and rejects "max"
  const dir = await mkdtemp(join(tmpdir(), 'gemini-effort-routes-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const db = await openFixtureConnection(join(dir, 'routes.sqlite'));
  t.after(async () => {
    if (db.open) await db.close();
  });
  await migrate(db);
  const credentials = JsonCredentialStore.fromPath(join(dir, 'credentials.json'));

  const savedXhigh = await saveRoutes(db, credentials, [{
    routeKind: 'default',
    routeId: 'text',
    selection: { providerId: 'gemini', modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' },
  }]);
  assert.equal(savedXhigh.defaultModels.find(r => r.routeId === 'text')?.selection?.reasoningEffort, 'xhigh');

  const savedMinimal = await saveRoutes(db, credentials, [{
    routeKind: 'default',
    routeId: 'text',
    selection: { providerId: 'gemini', modelId: 'gemma-4-31b-it', reasoningEffort: 'minimal' },
  }]);
  assert.equal(savedMinimal.defaultModels.find(r => r.routeId === 'text')?.selection?.reasoningEffort, 'minimal');

  await assert.rejects(
    saveRoutes(db, credentials, [{
      routeKind: 'default',
      routeId: 'text',
      selection: { providerId: 'gemini', modelId: 'gemini-4-hydrogen', reasoningEffort: 'max' },
    }]),
    err => err instanceof AiError && err.kind === 'InvalidInput',
  );
});

test('system-proxy supports SOCKS5 fallback, global Request POST bodies, proxy routing, timeout classification, and sanitized error diagnostics', async t => {
  // 1. macOS SOCKS5-only fallback & ALL_PROXY=socks5://
  const socksOnlyScutil = `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 1
  SOCKSProxy : 127.0.0.1
  SOCKSPort : 7891
}`;
  const socksCfg = parseMacOsScutilProxy(socksOnlyScutil);
  assert.equal(socksCfg.httpProxy, null);
  assert.equal(socksCfg.httpsProxy, null);
  assert.equal(socksCfg.socksProxy, 'socks5://127.0.0.1:7891');
  assert.equal(
    selectProxyUriForUrl(new URL('https://generativelanguage.googleapis.com/v1beta/models'), socksCfg),
    'socks5://127.0.0.1:7891',
  );

  const envSocks = readEnvProxy({ ALL_PROXY: 'socks5://127.0.0.1:1080' });
  assert.ok(envSocks !== null);
  assert.equal(
    selectProxyUriForUrl(new URL('https://generativelanguage.googleapis.com/v1beta/models'), envSocks),
    'socks5://127.0.0.1:1080',
  );

  // 2. globalThis.Request (GET + POST with body/headers) works seamlessly through OutboundHttpClient (undici.fetch)
  let receivedMethod = '';
  let receivedHeader = '';
  let receivedBody = '';
  let localFlakyCalls = 0;
  const localServer = createHttpServer((req, res) => {
    receivedMethod = req.method ?? '';
    receivedHeader = String(req.headers['x-ra-test'] ?? '');
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/flaky/models') {
        localFlakyCalls += 1;
        if (localFlakyCalls === 1) {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'temporary' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'demo-model' }] }));
        return;
      }
      if (req.url === '/forbidden/models') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'denied' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>(resolve => localServer.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => new Promise<void>(resolve => localServer.close(() => resolve())));
  const localPort = (localServer.address() as { readonly port: number }).port;

  const client = new OutboundHttpClient({ connectTimeoutMs: 5_000 });
  t.after(() => client.close());
  const postReq = new Request(`http://127.0.0.1:${localPort}/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ra-test': 'ok-value' },
    body: JSON.stringify({ hello: 'world' }),
  });
  const postRes = await client.fetch(postReq);
  assert.equal(postRes.status, 200);
  assert.deepEqual(await postRes.json(), { ok: true });
  assert.equal(receivedMethod, 'POST');
  assert.equal(receivedHeader, 'ok-value');
  assert.equal(receivedBody, JSON.stringify({ hello: 'world' }));

  // 3. Real proxy routing via local HTTP CONNECT proxy (verifying non-loopback traffic tunnels through ProxyAgent, never direct)
  let connectTarget = '';
  const proxyServer = createHttpServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  proxyServer.on('connect', (req, clientSocket, head) => {
    connectTarget = req.url ?? '';
    const upstream = netConnect(localPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => new Promise<void>(resolve => proxyServer.close(() => resolve())));
  const proxyPort = (proxyServer.address() as { readonly port: number }).port;

  const prevHttpProxy = process.env.HTTP_PROXY;
  const prevHttpsProxy = process.env.HTTPS_PROXY;
  const prevNoProxy = process.env.NO_PROXY;
  process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxyPort}`;
  process.env.NO_PROXY = '';
  invalidateSystemProxyCache();
  t.after(() => {
    if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
    else process.env.HTTP_PROXY = prevHttpProxy;
    if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = prevHttpsProxy;
    if (prevNoProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = prevNoProxy;
    invalidateSystemProxyCache();
  });

  const proxiedRes = await client.fetch('http://proxy-verified.example/v1/models');
  assert.equal(proxiedRes.status, 200);
  assert.deepEqual(await proxiedRes.json(), { ok: true });
  assert.equal(connectTarget, 'proxy-verified.example:80');

  // 4. Timeout classification & sanitized diagnostics (never leak proxy credentials or API keys)
  const connectTimeoutErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Connect Timeout Error'), {
      name: 'ConnectTimeoutError',
      code: 'UND_ERR_CONNECT_TIMEOUT',
    }),
  });
  assert.equal(isOutboundTimeoutError(connectTimeoutErr), true);
  assert.ok(describeOutboundError(connectTimeoutErr, 'https://generativelanguage.googleapis.com/v1beta/models?key=SECRET123').includes('UND_ERR_CONNECT_TIMEOUT'));
  assert.equal(
    describeOutboundError(connectTimeoutErr, 'https://generativelanguage.googleapis.com/v1beta/models?key=SECRET123').includes('SECRET123'),
    false,
  );

  // 5. Broken proxy port surfaces sanitized ECONNREFUSED diagnostic with proxy host:port (credentials stripped)
  const deadPortServer = createHttpServer();
  await new Promise<void>(resolve => deadPortServer.listen(0, '127.0.0.1', () => resolve()));
  const deadPort = (deadPortServer.address() as { readonly port: number }).port;
  await new Promise<void>(resolve => deadPortServer.close(() => resolve()));

  process.env.HTTP_PROXY = `http://secret-user:secret-pass@127.0.0.1:${deadPort}`;
  process.env.HTTPS_PROXY = `http://secret-user:secret-pass@127.0.0.1:${deadPort}`;
  invalidateSystemProxyCache();

  await assert.rejects(
    fetchModels(
      {
        providerId: 'gemini',
        displayName: 'Gemini API',
        authMode: 'api-key',
        protocol: 'openai-compatible',
        modelKinds: ['text'],
        defaultBaseUrls: ['https://generativelanguage.googleapis.com/v1beta/openai'],
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        usesDefaultBaseUrl: true,
        enabled: true,
        timeoutMs: 5000n,
        credentialConfigured: true,
        credentialMask: '••••test',
      },
      new ProviderSecret('AIzaSySuperSecretTestKey99999'),
    ),
    err => {
      assert.ok(err instanceof AiError);
      assert.equal(err.kind, 'TemporaryUnavailable');
      const msg = err.userMessage();
      assert.ok(msg.includes(`127.0.0.1:${deadPort}`), `expected proxy host:port in: ${msg}`);
      assert.ok(msg.includes('generativelanguage.googleapis.com'), `expected target host in: ${msg}`);
      assert.ok(msg.includes('ECONNREFUSED'), `expected ECONNREFUSED in: ${msg}`);
      assert.equal(msg.includes('secret-pass'), false, 'must never leak proxy password');
      assert.equal(msg.includes('AIzaSySuperSecretTestKey99999'), false, 'must never leak API key');
      return true;
    },
  );

  // 6. fetchModels retries once on transient HTTP 503 and surfaces HTTP status on persistent errors
  const recovered = await fetchModels(
    {
      providerId: 'openai',
      displayName: 'OpenAI',
      authMode: 'api-key',
      protocol: 'openai-responses',
      modelKinds: ['text'],
      defaultBaseUrls: ['https://api.openai.com/v1'],
      baseUrl: `http://127.0.0.1:${localPort}/flaky`,
      usesDefaultBaseUrl: false,
      enabled: true,
      timeoutMs: 5000n,
      credentialConfigured: true,
      credentialMask: '••••test',
    },
    new ProviderSecret('sk-test-retry-secret'),
  );
  assert.equal(localFlakyCalls, 2);
  assert.deepEqual(recovered.models.map(m => m.id), ['demo-model']);

  await assert.rejects(
    fetchModels(
      {
        providerId: 'openai',
        displayName: 'OpenAI',
        authMode: 'api-key',
        protocol: 'openai-responses',
        modelKinds: ['text'],
        defaultBaseUrls: ['https://api.openai.com/v1'],
        baseUrl: `http://127.0.0.1:${localPort}/forbidden`,
        usesDefaultBaseUrl: false,
        enabled: true,
        timeoutMs: 5000n,
        credentialConfigured: true,
        credentialMask: '••••test',
      },
      new ProviderSecret('sk-test-forbidden-secret'),
    ),
    err => {
      assert.ok(err instanceof AiError);
      assert.equal(err.code(), 'authentication');
      assert.ok(err.userMessage().includes('HTTP 403'), `expected HTTP 403 in: ${err.userMessage()}`);
      assert.equal(err.userMessage().includes('sk-test-forbidden-secret'), false);
      return true;
    },
  );

  // 7. Invalid API key characters rejected cleanly at save time (never silently failing at fetch time)
  const credDir = await mkdtemp(join(tmpdir(), 'cred-invalid-chars-'));
  t.after(() => rm(credDir, { recursive: true, force: true }));
  const credStore = JsonCredentialStore.fromPath(join(credDir, 'credentials.json'));
  await assert.rejects(
    async () => credStore.set('gemini', 'AIzaSyTest\nBadKey'),
    err => err instanceof AiError && err.kind === 'InvalidInput',
  );
  await assert.rejects(
    async () => credStore.set('gemini', 'AIzaSyTest\u200bZeroWidth'),
    err => err instanceof AiError && err.kind === 'InvalidInput',
  );
});

test('model catalog outputTokenLimit resolution, provider-native cache, and safe context-window clamping', async t => {
  // 1. Direct clamping invariants
  assert.equal(resolveMaxOutputTokens(65536, null, null), 65536);
  assert.equal(resolveMaxOutputTokens(65536, null, 1_048_576n), 65536);
  assert.equal(resolveMaxOutputTokens(65536, 32768n, 1_048_576n), 32768);
  assert.equal(resolveMaxOutputTokens(4096, 16384n, 128_000n), 16384);
  assert.equal(resolveMaxOutputTokens(65536, 65536n, 32_768n), 16384);
  assert.equal(resolveMaxOutputTokens(65536, null, 8_192n), 4096);
  assert.equal(resolveMaxOutputTokens(65536, 65536n, 1n), 1);

  const dir = await mkdtemp(join(tmpdir(), 'model-output-limits-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'limits.sqlite');
  const metadataPath = join(dir, 'models-opencode-ai.json');
  const providerLimitsPath = providerLimitsPathForMetadataCache(metadataPath);
  const credentials = JsonCredentialStore.fromPath(join(dir, 'credentials.json'));
  await credentials.set('openai', 'sk-test-openai-limits');
  await credentials.set('gemini', 'AIzaSyTestGeminiLimitsKey');

  // 2. Serve a mock Gemini native /v1beta/models catalog with real inputTokenLimit & outputTokenLimit
  const server = createHttpServer((req, res) => {
    const url = req.url ?? '';
    if (url.startsWith('/v1beta/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          {
            name: 'models/gemini-4-hydrogen',
            displayName: 'Gemini 4 Hydrogen',
            supportedGenerationMethods: ['generateContent'],
            thinking: true,
            inputTokenLimit: 1_048_576,
            outputTokenLimit: 65_536,
          },
          {
            name: 'models/gemini-compact-8k',
            displayName: 'Gemini Compact 8K',
            supportedGenerationMethods: ['generateContent'],
            thinking: false,
            inputTokenLimit: 8_192,
            outputTokenLimit: 65_536,
          },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const geminiBaseUrl = `http://127.0.0.1:${addr.port}/v1beta/openai`;

  const db = await openFixtureConnection(dbPath);
  t.after(async () => {
    if (db.open) await db.close();
  });
  await migrate(db);
  await saveProvider(db, credentials, {
    providerId: 'openai',
    enabled: true,
    baseUrl: 'https://api.openai.com/v1',
    timeoutMs: 30000n,
    authMode: 'api-key',
    protocol: 'openai-responses',
  });
  await saveProvider(db, credentials, {
    providerId: 'gemini',
    enabled: true,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    timeoutMs: 30000n,
    authMode: 'api-key',
    protocol: 'openai-compatible',
  });

  // 3. fetchModels persists Gemini native limits into provider-model-limits.json
  const fetched = await fetchModels(
    {
      providerId: 'gemini',
      displayName: 'Google Gemini',
      authMode: 'api-key',
      protocol: 'openai-compatible',
      modelKinds: ['text'],
      defaultBaseUrls: [geminiBaseUrl],
      baseUrl: geminiBaseUrl,
      usesDefaultBaseUrl: false,
      enabled: true,
      timeoutMs: 10000n,
      credentialConfigured: true,
      credentialMask: '••••test',
    },
    new ProviderSecret('AIzaSyTestGeminiLimitsKey'),
    { providerLimitsCacheFile: providerLimitsPath },
  );
  assert.ok(fetched.models.some(m => m.id === 'gemini-4-hydrogen'));

  // 4. Write models-opencode-ai.json with OpenAI limit.output=32768 and conflicting lower Gemini limit
  await writeFile(metadataPath, JSON.stringify({
    openai: {
      models: {
        'gpt-5.4': { limit: { context: 400_000, output: 32_768 } },
      },
    },
    google: {
      models: {
        'gemini-4-hydrogen': { limit: { context: 200_000, output: 8_192 } },
      },
    },
  }));

  const appStore = await AppStore.forTest(db, join(dir, 'objects'));
  const resolver = AgentModelResolver.fromAppStore(appStore, credentials);
  resolver.contextMetadata = metadataPath;

  // 5. OpenAI API-key model picks up limit.output=32768 from models-opencode-ai.json (instead of hardcoded 4096)
  const preparedOpenAi = await resolver.prepare(AgentHost.General, {
    providerId: 'openai',
    modelId: 'gpt-5.4',
    reasoningEffort: 'medium',
    serviceTier: null,
  });
  assert.equal(preparedOpenAi.contextWindowTokens(), 400_000n);
  assert.equal(preparedOpenAi.outputTokenLimit(), 32_768n);
  const openAiProfile = executionProfile(preparedOpenAi.identity(), AgentExecutionMode.ChatGptDefault)
    .withPreparedModelLimits(preparedOpenAi);
  assert.equal(openAiProfile.max_output_tokens, 32_768);
  assert.equal(openAiProfile.limits.response.argumentBytes, 262_144n);

  // 6. Gemini native cache takes priority over models-opencode-ai.json (1M context & 65536 output)
  const preparedGemini = await resolver.prepare(AgentHost.General, {
    providerId: 'gemini',
    modelId: 'gemini-4-hydrogen',
    reasoningEffort: 'medium',
    serviceTier: null,
  });
  assert.equal(preparedGemini.contextWindowTokens(), 1_048_576n);
  assert.equal(preparedGemini.outputTokenLimit(), 65_536n);
  const geminiProfile = executionProfile(preparedGemini.identity(), AgentExecutionMode.ChatGptDefault)
    .withPreparedModelLimits(preparedGemini);
  assert.equal(geminiProfile.max_output_tokens, 65_536);

  // 7. Small-window model clamps 65536 safely down to contextWindow / 2 (4096) and resolves context budget cleanly
  const preparedCompact = await resolver.prepare(AgentHost.General, {
    providerId: 'gemini',
    modelId: 'gemini-compact-8k',
    reasoningEffort: null,
    serviceTier: null,
  });
  assert.equal(preparedCompact.contextWindowTokens(), 8_192n);
  assert.equal(preparedCompact.outputTokenLimit(), 65_536n);
  const compactProfile = executionProfile(preparedCompact.identity(), AgentExecutionMode.ChatGptDefault)
    .withPreparedModelLimits(preparedCompact);
  assert.equal(compactProfile.max_output_tokens, 4_096);

  const conversationId = randomUUID();
  await db.run(
    "insert into agent_conversations (id, title, created_at, updated_at) values (?1, 'Limits Test', 'now', 'now')",
    [conversationId],
  );
  const submissions = new SqliteSubmissionStore(appStore.sharedAgentConnection());
  const compactRecord = await submissions.put(conversationId, randomUUID(), {
    remoteCompactionV2: null,
    userInput: [],
    skillInstructions: [],
    instructions: [],
    instructionConfigs: [],
    skills: [],
    text: 'ping',
    model: preparedCompact.identity(),
    reasoningEffort: null,
    serviceTier: null,
    context: [],
  });
  const compactTransport = await compactProfile.transport(appStore, compactRecord, preparedCompact);
  await compactTransport.prepareContextPolicy();

  // 8. Resuming a conversation with a legacy saved 16384 context policy transitions cleanly to 65536
  const legacyProfile = executionProfile(preparedGemini.identity(), AgentExecutionMode.ChatGptDefault);
  legacyProfile.max_output_tokens = 16_384;
  const legacyRecord = await submissions.put(conversationId, randomUUID(), {
    remoteCompactionV2: null,
    userInput: [],
    skillInstructions: [],
    instructions: [],
    instructionConfigs: [],
    skills: [],
    text: 'turn 1',
    model: preparedGemini.identity(),
    reasoningEffort: 'medium',
    serviceTier: null,
    context: [],
  });
  const legacyTransport = await legacyProfile.transport(appStore, legacyRecord, preparedGemini);
  await legacyTransport.prepareContextPolicy();

  const resumedRecord = await submissions.put(conversationId, randomUUID(), {
    remoteCompactionV2: null,
    userInput: [],
    skillInstructions: [],
    instructions: [],
    instructionConfigs: [],
    skills: [],
    text: 'turn 2',
    model: preparedGemini.identity(),
    reasoningEffort: 'medium',
    serviceTier: null,
    context: [],
  });
  const resumedTransport = await geminiProfile.transport(appStore, resumedRecord, preparedGemini);
  await resumedTransport.prepareContextPolicy();
});
