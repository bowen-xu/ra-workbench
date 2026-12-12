// Original core/ai/llm_configuration.rs. Provider catalog remains owned by the SDK.
import defaults from '@research-assistant/core/ai/provider-defaults' with { type: 'json' };
import type { Connection } from '../storage/connection.mts';
import type { JsonCredentialStore, ProviderSecret } from './credential.mts';
import { AiError } from './error.mts';
import type { AiProviderSettings, LlmConfiguration, LlmModelDescriptor, LlmModelRoute, LlmModelRouteDraft, LlmModelSelection, LlmModelSelectionDraft, LlmProviderConfig, LlmProviderConfigDraft, LlmProviderModels } from './model.mts';
import { ProviderCatalogSerde, ModelsResponseSerde, type ProviderCatalog, type ProviderCatalogEntry } from './llm-configuration.wire.mts';
import { text, optionalText, integer, boolean, transaction, type SqlRow } from './sql-values.mts';

const MAX_MODEL_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_ROUTES = [['text', '文本模型'], ['embedding', 'Embedding 模型'], ['vision', '视觉模型']] as const;
const CORE_USE_CASE_ROUTES: readonly (readonly [string, string, 'text' | 'vision'])[] = [
  ['selection_explanation', '解释所选内容', 'text'],
  ['reference_extraction', '提取参考文献', 'text'],
  ['matrix_synthesis', '多源综合', 'text'],
];
const USE_CASE_ID = /^[a-z][a-z0-9_]{0,63}$/u;
const VISION_USE_CASE_SUFFIX = /_(overview|reading_chat|vision)$/u;

export interface RegisteredUseCaseRoute {
  readonly id: string;
  readonly label: string;
  readonly modelKind: 'text' | 'vision';
}
const registeredUseCaseRoutes = new Map<string, RegisteredUseCaseRoute>();

export function registerUseCaseRoutes(routes: readonly RegisteredUseCaseRoute[]): void {
  for (const entry of routes) {
    if (USE_CASE_ID.test(entry.id))
      registeredUseCaseRoutes.set(entry.id, entry);
  }
}

function useCaseRoutes(): readonly (readonly [string, string, 'text' | 'vision'])[] {
  const merged = new Map<string, readonly [string, string, 'text' | 'vision']>(CORE_USE_CASE_ROUTES.map(entry => [entry[0], entry]));
  for (const entry of registeredUseCaseRoutes.values()) {
    merged.set(entry.id, [entry.id, entry.label, entry.modelKind]);
  }
  return [...merged.values()];
}

interface StoredProviderConfig {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly timeoutMs: bigint;
}
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

export function catalog(): ProviderCatalog {
  let value: ProviderCatalog;
  try {
    value = ProviderCatalogSerde.decode(ProviderCatalogSerde.encode(defaults));
  } catch {
    throw new AiError('InvalidInput', '内置 Provider 目录格式无效');
  }
  if (value.schemaVersion !== 1 || value.providers.length === 0) {
    throw new AiError('InvalidInput', '内置 Provider 目录版本无效');
  }
  const ids = new Set<string>();
  for (const provider of value.providers) {
    if (ids.has(provider.id) || provider.modelKinds.length === 0 || !['api-key', 'chatgpt-login'].includes(provider.authMode) || !['openai-compatible', 'codex-cli'].includes(provider.protocol)
      || provider.authMode === 'api-key' && provider.defaultBaseUrls.length === 0 || provider.authMode === 'chatgpt-login' && provider.defaultBaseUrls.length !== 0) {
      throw new AiError('InvalidInput', '内置 Provider 目录内容无效');
    }
    ids.add(provider.id);
    for (const baseUrl of provider.defaultBaseUrls) {
      validateBaseUrl(provider.id, baseUrl);
    }
  }
  return value;
}

export async function getConfiguration(connection: Connection, credentials: JsonCredentialStore): Promise<LlmConfiguration> {
  const entries = catalog();
  const stored = await loadStoredProviders(connection);
  const providers: LlmProviderConfig[] = [];
  for (const entry of entries.providers) {
    providers.push(await providerConfig(entry, stored.get(entry.id), credentials));
  }
  const selections = await loadRoutes(connection);
  return {
    providers,
    defaultModels: DEFAULT_ROUTES.map(([id, label]) => route('default', id, label, id, selections)),
    useCases: useCaseRoutes().map(([id, label, kind]) => route('use_case', id, label, kind, selections)),
  };
}

export async function saveProvider(connection: Connection, credentials: JsonCredentialStore, draft: LlmProviderConfigDraft): Promise<LlmConfiguration> {
  const entry = catalog().providers.find(provider => provider.id === draft.providerId);
  if (entry === undefined)
    throw new AiError('InvalidInput', '未知 LLM Provider');
  if (draft.timeoutMs < 1000n || draft.timeoutMs > 300000n) {
    throw new AiError('InvalidInput', 'Provider 超时必须在 1–300 秒之间');
  }
  const baseUrl = trim(draft.baseUrl);
  if (baseUrl !== '')
    validateBaseUrl(entry.id, baseUrl);
  if (entry.authMode === 'chatgpt-login') {
    if (baseUrl !== '') {
      throw new AiError('InvalidInput', 'ChatGPT 登录 Provider 不接受 Base URL');
    }
  } else if (draft.enabled && !(await credentials.summary(entry.id)).configured) {
    throw new AiError('CredentialMissing');
  }
  await connection.run(`update llm_provider_configs
         set enabled = ?2, base_url = ?3, timeout_ms = ?4,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where provider_id = ?1`, [entry.id, draft.enabled, baseUrl, draft.timeoutMs]);
  return getConfiguration(connection, credentials);
}

export async function saveRoutes(connection: Connection, credentials: JsonCredentialStore, drafts: readonly LlmModelRouteDraft[]): Promise<LlmConfiguration> {
  const entries = catalog(), seen = new Set<string>();
  for (const draft of drafts) {
    const key = JSON.stringify([draft.routeKind, draft.routeId]);
    if (seen.has(key))
      throw new AiError('InvalidInput', '模型路由包含重复项目');
    seen.add(key);
    const kind = routeModelKind(draft.routeKind, draft.routeId);
    if (kind === null)
      throw new AiError('InvalidInput', '未知模型路由');
    if (draft.selection !== null) {
      const provider = entries.providers.find(provider => provider.id === draft.selection!.providerId);
      if (provider === undefined) {
        throw new AiError('InvalidInput', '模型路由引用了未知 Provider');
      }
      if (!provider.modelKinds.includes(kind)) {
        throw new AiError('InvalidInput', `${provider.displayName} 不支持 ${kind} 模型`);
      }
      if (trim(draft.selection.modelId) === '' || Buffer.byteLength(trim(draft.selection.modelId)) > 240) {
        throw new AiError('InvalidInput', '模型 ID 不能为空且不得超过 240 字符');
      }
    }
  }
  await transaction(connection, async (tx) => {
    for (const draft of drafts)
      await persistRoute(tx, draft);
  });
  return getConfiguration(connection, credentials);
}

export async function providerForModelFetch(connection: Connection, credentials: JsonCredentialStore, providerId: string): Promise<readonly [LlmProviderConfig, ProviderSecret]> {
  const provider = (await getConfiguration(connection, credentials)).providers.find(provider => provider.providerId === providerId);
  if (provider === undefined) {
    throw new AiError('InvalidInput', '未知 LLM Provider');
  }
  return [provider, await credentials.resolve(providerId)];
}

export async function selectionForRoute(connection: Connection, routeKind: string, routeId: string): Promise<LlmModelSelection | null> {
  return (await loadRoutes(connection)).get(routeKey(routeKind, routeId)) ?? null;
}

export async function fetchModels(provider: LlmProviderConfig, secret: ProviderSecret): Promise<LlmProviderModels> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/models`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${secret.expose()}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(Number(provider.timeoutMs)),
    });
  } catch (cause) {
    throw new AiError(cause instanceof Error && cause.name === 'TimeoutError' ? 'Timeout' : 'TemporaryUnavailable');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw httpError(response.status);
  }
  const length = response.headers.get('content-length');
  if (length !== null && BigInt(length) > BigInt(MAX_MODEL_RESPONSE_BYTES)) {
    await response.body?.cancel();
    throw new AiError('Provider', 'invalid_response');
  }
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
  if (raw.length > MAX_MODEL_RESPONSE_BYTES) {
    throw new AiError('Provider', 'invalid_response');
  }
  let parsed;
  try {
    parsed = ModelsResponseSerde.decode(raw);
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
  const ids = [...new Set(parsed.data.map(model => trim(model.id)).filter(id => id !== '' && Buffer.byteLength(id) <= 240))].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const models: LlmModelDescriptor[] = ids.map(id => ({
    displayName: id,
    id,
    description: '',
    isDefault: false,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    supportsFastMode: false,
    contextWindowTokens: null,
    contextWindowSource: null,
  }));
  return {
    providerId: provider.providerId,
    models,
    catalog: null,
  };
}

async function loadStoredProviders(connection: Connection): Promise<Map<string, StoredProviderConfig>> {
  return new Map((await connection.all('select provider_id, enabled, base_url, timeout_ms from llm_provider_configs', []) as SqlRow[]).map(row => [
    text(row, 'provider_id'),
    {
      enabled: boolean(row, 'enabled'),
      baseUrl: text(row, 'base_url'),
      timeoutMs: integer(row, 'timeout_ms'),
    },
  ]));
}

async function providerConfig(entry: ProviderCatalogEntry, stored: StoredProviderConfig | undefined, credentials: JsonCredentialStore): Promise<LlmProviderConfig> {
  const storedBaseUrl = trim(stored?.baseUrl ?? '');
  const usesDefaultBaseUrl = storedBaseUrl === '';
  const summary = entry.authMode === 'api-key' ? await credentials.summary(entry.id) : null;
  return {
    providerId: entry.id,
    displayName: entry.displayName,
    authMode: entry.authMode,
    protocol: entry.protocol,
    modelKinds: entry.modelKinds,
    defaultBaseUrls: entry.defaultBaseUrls,
    baseUrl: usesDefaultBaseUrl ? entry.defaultBaseUrls[0] ?? '' : storedBaseUrl,
    usesDefaultBaseUrl,
    enabled: stored?.enabled ?? false,
    timeoutMs: stored?.timeoutMs ?? 60000n,
    credentialConfigured: summary?.configured ?? false,
    credentialMask: summary?.maskedValue ?? null,
  };
}
type Routes = ReadonlyMap<string, LlmModelSelection>;
const routeKey = (kind: string, id: string): string => JSON.stringify([kind, id]);

async function loadRoutes(connection: Connection): Promise<Routes> {
  return new Map((await connection.all('select route_kind, route_id, provider_id, model_id, reasoning_effort from llm_model_routes', []) as SqlRow[]).map(row => [
    routeKey(text(row, 'route_kind'), text(row, 'route_id')),
    {
      providerId: text(row, 'provider_id'),
      modelId: text(row, 'model_id'),
      reasoningEffort: optionalText(row, 'reasoning_effort'),
    },
  ]));
}

function route(routeKind: string, routeId: string, label: string, modelKind: string, selections: Routes): LlmModelRoute {
  return {
    routeKind,
    routeId,
    label,
    modelKind,
    selection: selections.get(routeKey(routeKind, routeId)) ?? null,
  };
}

function routeModelKind(kind: string, id: string): string | null {
  if (kind === 'default') {
    return DEFAULT_ROUTES.some(([route]) => route === id) ? id : null;
  }
  if (kind !== 'use_case' || !USE_CASE_ID.test(id))
    return null;
  const known = useCaseRoutes().find(([route]) => route === id);
  if (known !== undefined)
    return known[2];
  return VISION_USE_CASE_SUFFIX.test(id) ? 'vision' : 'text';
}

async function persistRoute(tx: Connection, draft: LlmModelRouteDraft): Promise<void> {
  if (draft.selection === null) {
    await tx.run('delete from llm_model_routes where route_kind = ?1 and route_id = ?2', [draft.routeKind, draft.routeId]);
    return;
  }
  const modelKind = routeModelKind(draft.routeKind, draft.routeId);
  if (modelKind === null)
    throw new AiError('InvalidInput', '未知模型路由');
  await tx.run(`insert into llm_model_routes
             (route_kind, route_id, model_kind, provider_id, model_id, reasoning_effort, updated_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             on conflict(route_kind, route_id) do update set
                 model_kind = excluded.model_kind,
                 provider_id = excluded.provider_id,
                 model_id = excluded.model_id,
                 reasoning_effort = excluded.reasoning_effort,
                 updated_at = excluded.updated_at`, [
    draft.routeKind,
    draft.routeId,
    modelKind,
    draft.selection.providerId,
    trim(draft.selection.modelId),
    normalizedReasoningEffort(draft.selection.providerId, draft.selection.reasoningEffort),
  ]);
}

function normalizedReasoningEffort(providerId: string, input: string | null): string | null {
  const value = input === null ? null : trim(input) || null;
  if (providerId !== 'openai')
    return null;
  if (value !== null && !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)) {
    throw new AiError('InvalidInput', 'OpenAI reasoning effort 无效');
  }
  return value;
}

export async function resolveModelSelection(connection: Connection, taskKind: string, override: LlmModelSelectionDraft | null): Promise<LlmModelSelection> {
  if (override !== null) {
    const modelId = trim(override.modelId);
    if (modelId === '' || Buffer.byteLength(modelId) > 240) {
      throw new AiError('InvalidInput', '模型 ID 不能为空且不得超过 240 字符');
    }
    return {
      providerId: override.providerId,
      modelId,
      reasoningEffort: normalizedReasoningEffort(override.providerId, override.reasoningEffort),
    };
  }
  const routes = await loadRoutes(connection);
  const kind = routeModelKind('use_case', taskKind) ?? 'text';
  const selection = routes.get(routeKey('use_case', taskKind)) ?? routes.get(routeKey('default', kind)) ?? routes.get(routeKey('default', 'text'));
  if (selection === undefined) {
    throw new AiError('InvalidInput', '请先配置文本模型或当前功能模型');
  }
  return selection;
}

export async function generationSettings(connection: Connection, credentials: JsonCredentialStore, providerId: string, modelId: string): Promise<AiProviderSettings> {
  const provider = (await getConfiguration(connection, credentials)).providers.find(provider => provider.providerId === providerId);
  if (provider === undefined) {
    throw new AiError('InvalidInput', '未知文本生成 Provider');
  }
  if (!provider.enabled || !provider.modelKinds.includes('text')) {
    throw new AiError('InvalidInput', '所选文本生成 Provider 尚未启用');
  }
  return {
    providerId: provider.providerId,
    providerKind: 'generation',
    enabled: provider.enabled,
    baseUrl: provider.baseUrl,
    region: '',
    modelId,
    thinkingMode: 'disabled',
    timeoutMs: provider.timeoutMs,
    isCloud: true,
    credentialConfigured: provider.credentialConfigured,
    credentialMask: provider.credentialMask,
    updatedAt: '',
  };
}

export function validateBaseUrl(providerId: string, value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(trim(value));
  } catch {
    throw new AiError('InvalidInput', 'Provider Base URL 无效');
  }
  const expected = providerId === 'deepseek' ? parsed.hostname === 'api.deepseek.com' : providerId === 'qwen' && parsed.hostname.endsWith('.aliyuncs.com');
  if (parsed.protocol !== 'https:' || !expected || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new AiError('InvalidInput', 'Provider Base URL 必须是目录所允许的无凭据 HTTPS 地址');
  }
}

function httpError(status: number): AiError {
  return new AiError('Provider', status === 401 || status === 403 ? 'authentication' : status === 402 ? 'insufficient_balance' : status === 429 ? 'rate_limited' : status >= 500 && status <= 599 ? 'temporary_unavailable' : 'invalid_request');
}
