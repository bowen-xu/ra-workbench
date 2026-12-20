// Original core/ai/llm_configuration.rs. Provider catalog remains owned by the SDK.
import defaults from '@research-assistant/core/ai/provider-defaults' with { type: 'json' };
import type { Connection } from '../storage/connection.mts';
import type { JsonCredentialStore, ProviderSecret } from './credential.mts';
import { AiError } from './error.mts';
import { writeProviderModelLimits } from './model-metadata.mts';
import {
  describeOutboundError,
  isOutboundHeaderInputError,
  isOutboundTimeoutError,
  isRetryableOutboundTransportError,
  outboundFetch,
} from './provider/system-proxy.mts';
import type { AiProviderSettings, LlmConfiguration, LlmModelDescriptor, LlmModelRoute, LlmModelRouteDraft, LlmModelSelection, LlmModelSelectionDraft, LlmProviderConfig, LlmProviderConfigDraft, LlmProviderModels } from './model.mts';
import { ProviderCatalogSerde, ModelsResponseSerde, GeminiNativeModelsResponseSerde, type GeminiNativeModelEntry, type ProviderCatalog, type ProviderCatalogEntry } from './llm-configuration.wire.mts';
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

export const SUPPORTED_LLM_AUTH_MODES = ['api-key', 'chatgpt-login'] as const;
export type SupportedLlmAuthMode = (typeof SUPPORTED_LLM_AUTH_MODES)[number];
export const SUPPORTED_LLM_PROTOCOLS = ['openai-compatible', 'openai-chat', 'openai-responses', 'codex-cli'] as const;
export type SupportedLlmProtocol = (typeof SUPPORTED_LLM_PROTOCOLS)[number];
export const OPENAI_PLATFORM_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

const GEMINI_PROVIDER_CATALOG_ENTRY: ProviderCatalogEntry = {
  id: 'gemini',
  displayName: 'Gemini API',
  authMode: 'api-key',
  protocol: 'openai-compatible',
  defaultBaseUrls: [GEMINI_DEFAULT_BASE_URL],
  modelKinds: ['text', 'embedding', 'vision'],
};

export interface StoredProviderConfig {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly timeoutMs: bigint;
  readonly authMode: string | null;
  readonly protocol: string | null;
}

export function resolveProviderTransportSpec(
  entry: ProviderCatalogEntry,
  overrideAuthMode?: string | null,
  overrideProtocol?: string | null,
): {
  readonly authMode: SupportedLlmAuthMode;
  readonly protocol: SupportedLlmProtocol;
  readonly defaultBaseUrls: readonly string[];
} {
  const rawAuthMode = overrideAuthMode != null && trim(overrideAuthMode) !== '' ? trim(overrideAuthMode) : entry.authMode;
  const rawProtocol = overrideProtocol != null && trim(overrideProtocol) !== '' ? trim(overrideProtocol) : entry.protocol;
  if (!(SUPPORTED_LLM_AUTH_MODES as readonly string[]).includes(rawAuthMode)) {
    throw new AiError('InvalidInput', 'Provider 鉴权模式无效');
  }
  if (!(SUPPORTED_LLM_PROTOCOLS as readonly string[]).includes(rawProtocol)) {
    throw new AiError('InvalidInput', 'Provider 传输协议无效');
  }
  const authMode = rawAuthMode as SupportedLlmAuthMode;
  const protocol = rawProtocol as SupportedLlmProtocol;
  if (authMode === 'chatgpt-login') {
    if (entry.authMode !== 'chatgpt-login' || protocol !== 'codex-cli') {
      throw new AiError('InvalidInput', 'ChatGPT 登录鉴权仅支持内置 Codex Responses 传输协议');
    }
    return {
      authMode,
      protocol,
      defaultBaseUrls: [],
    };
  }
  if (protocol === 'codex-cli') {
    throw new AiError('InvalidInput', 'API Key 鉴权不支持 codex-cli 协议，请选用 openai-responses 或 openai-chat');
  }
  const defaultBaseUrls =
    entry.defaultBaseUrls.length > 0
      ? entry.defaultBaseUrls
      : entry.id === 'openai'
        ? [OPENAI_PLATFORM_DEFAULT_BASE_URL]
        : [];
  if (defaultBaseUrls.length === 0) {
    throw new AiError('InvalidInput', 'API Key Provider 缺少默认 Base URL');
  }
  return {
    authMode,
    protocol,
    defaultBaseUrls,
  };
}
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

export function normalizeProviderModelId(providerId: string, rawModelId: string): string {
  const id = trim(rawModelId);
  if (providerId === 'gemini' && id.startsWith('models/')) {
    return trim(id.slice('models/'.length));
  }
  return id;
}

export function catalog(): ProviderCatalog {
  let value: ProviderCatalog;
  try {
    const rawProviders = Array.isArray((defaults as { readonly providers?: unknown }).providers)
      ? (defaults as { readonly providers: readonly ProviderCatalogEntry[] }).providers
      : null;
    const rawCatalog =
      rawProviders !== null && !rawProviders.some(provider => provider.id === 'gemini')
        ? { ...defaults, providers: [...rawProviders, GEMINI_PROVIDER_CATALOG_ENTRY] }
        : defaults;
    value = ProviderCatalogSerde.decode(ProviderCatalogSerde.encode(rawCatalog));
  } catch {
    throw new AiError('InvalidInput', '内置 Provider 目录格式无效');
  }
  if (value.schemaVersion !== 1 || value.providers.length === 0) {
    throw new AiError('InvalidInput', '内置 Provider 目录版本无效');
  }
  const ids = new Set<string>();
  for (const provider of value.providers) {
    if (ids.has(provider.id) || provider.modelKinds.length === 0 || !(SUPPORTED_LLM_AUTH_MODES as readonly string[]).includes(provider.authMode) || !(SUPPORTED_LLM_PROTOCOLS as readonly string[]).includes(provider.protocol)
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
  const existing = (await loadStoredProviders(connection)).get(entry.id);
  const requestedAuthMode = draft.authMode !== undefined ? draft.authMode : (existing?.authMode ?? null);
  const requestedProtocol = draft.protocol !== undefined ? draft.protocol : (existing?.protocol ?? null);
  const spec = resolveProviderTransportSpec(entry, requestedAuthMode, requestedProtocol);
  const baseUrl = trim(draft.baseUrl);
  if (baseUrl !== '')
    validateBaseUrl(entry.id, baseUrl);
  if (spec.authMode === 'chatgpt-login') {
    if (baseUrl !== '') {
      throw new AiError('InvalidInput', 'ChatGPT 登录 Provider 不接受 Base URL');
    }
  } else if (draft.enabled && !(await credentials.summary(entry.id)).configured) {
    throw new AiError('CredentialMissing');
  }
  const storedAuthMode = spec.authMode === entry.authMode ? null : spec.authMode;
  const storedProtocol = spec.protocol === entry.protocol ? null : spec.protocol;
  const hasTransportColumns = await hasProviderTransportColumns(connection);
  if (hasTransportColumns) {
    await connection.run(`insert into llm_provider_configs
           (provider_id, enabled, base_url, timeout_ms, auth_mode, protocol, updated_at)
           values (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           on conflict(provider_id) do update set
             enabled = excluded.enabled,
             base_url = excluded.base_url,
             timeout_ms = excluded.timeout_ms,
             auth_mode = excluded.auth_mode,
             protocol = excluded.protocol,
             updated_at = excluded.updated_at`, [entry.id, draft.enabled, baseUrl, draft.timeoutMs, storedAuthMode, storedProtocol]);
  } else {
    if (storedAuthMode !== null || storedProtocol !== null) {
      throw new AiError('InvalidInput', '数据库尚未升级至支持自定义协议版本');
    }
    await connection.run(`insert into llm_provider_configs
           (provider_id, enabled, base_url, timeout_ms, updated_at)
           values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           on conflict(provider_id) do update set
             enabled = excluded.enabled,
             base_url = excluded.base_url,
             timeout_ms = excluded.timeout_ms,
             updated_at = excluded.updated_at`, [entry.id, draft.enabled, baseUrl, draft.timeoutMs]);
  }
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
      const normalizedId = normalizeProviderModelId(provider.id, draft.selection.modelId);
      if (normalizedId === '' || Buffer.byteLength(normalizedId) > 240) {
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

interface RawGeminiCandidate {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly thinking: boolean;
  readonly contextTokens: bigint | null;
  readonly outputTokens: bigint | null;
}

export interface GeminiReasoningProfile {
  readonly supportedReasoningEfforts: readonly string[];
  readonly defaultReasoningEffort: string | null;
}

export function resolveGeminiReasoningProfile(
  rawModelId: string,
  thinking: boolean,
  outputTokenLimit: bigint | null = null,
): GeminiReasoningProfile {
  if (!thinking) {
    return { supportedReasoningEfforts: [], defaultReasoningEffort: null };
  }
  const normalized = normalizeProviderModelId('gemini', rawModelId).toLowerCase();
  // Gemma thinking models (e.g. gemma-4-*) expose a binary thinking_level switch: minimal (off) / high (on).
  if (normalized.startsWith('gemma-')) {
    return {
      supportedReasoningEfforts: ['minimal', 'high'],
      defaultReasoningEffort: 'high',
    };
  }
  const version = normalized.startsWith('gemini-') ? dynamicLeadingVersion('gemini', normalized) : -1;
  // Legacy Gemini 2.x models use thinking_budget; Flash variants can disable thinking via "none", while Pro requires thinking.
  if (version > 0 && version < 3) {
    const canDisable = normalized.includes('flash');
    return {
      supportedReasoningEfforts: canDisable ? ['none', 'low', 'medium', 'high'] : ['low', 'medium', 'high'],
      defaultReasoningEffort: 'medium',
    };
  }
  // Gemini 4+ high-headroom reasoning models (outputTokenLimit >= 65536) support xhigh; 32k-capped variants stop at high.
  if (version >= 4) {
    const supportsXhigh = outputTokenLimit !== null && outputTokenLimit >= 65536n;
    return {
      supportedReasoningEfforts: supportsXhigh ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high'],
      defaultReasoningEffort: 'medium',
    };
  }
  // Gemini 3.x Flash-Lite models default to minimal (zero thinking tokens) and support minimal..high.
  if (version >= 3 && normalized.includes('flash-lite')) {
    return {
      supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'minimal',
    };
  }
  // Gemini 3.x Pro / Flash, unversioned aliases (*-latest), and other thinking models universally accept low/medium/high.
  return {
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  };
}

function dynamicLeadingVersion(providerId: string, modelId: string): number {
  const prefix = `${providerId}-`;
  const rest = modelId.startsWith(prefix) ? modelId.slice(prefix.length) : modelId;
  const match = /^(\d+(?:\.\d+)?)(?=-|$)/u.exec(rest);
  if (match === null) {
    return -1;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : -1;
}

function compareDynamicGeminiCandidates(a: RawGeminiCandidate, b: RawGeminiCandidate): number {
  // 1. General full-context reasoning models (from dynamic API metadata) before narrow-context / non-thinking endpoints (TTS, image, music).
  const aTier = a.thinking && a.contextTokens !== null && a.contextTokens >= 262144n ? 0 : a.thinking ? 1 : 2;
  const bTier = b.thinking && b.contextTokens !== null && b.contextTokens >= 262144n ? 0 : b.thinking ? 1 : 2;
  if (aTier !== bTier) {
    return aTier - bTier;
  }
  // 2. Primary provider family (`gemini-*`) before auxiliary families (`gemma-*`, `lyria-*`, etc.).
  const aPrimary = a.id.startsWith('gemini-') ? 0 : 1;
  const bPrimary = b.id.startsWith('gemini-') ? 0 : 1;
  if (aPrimary !== bPrimary) {
    return aPrimary - bPrimary;
  }
  // 3. Generic parsed leading version descending (e.g. 5 > 4 > 3.8 > 3.1 > 3 > 2.5 > unversioned aliases).
  const aVersion = dynamicLeadingVersion('gemini', a.id);
  const bVersion = dynamicLeadingVersion('gemini', b.id);
  if (aVersion !== bVersion) {
    return bVersion - aVersion;
  }
  return Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));
}

async function fetchOpenAiCompatibleModelIds(provider: LlmProviderConfig, secret: ProviderSecret): Promise<readonly string[]> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/u, '')}/models`;
  let response: Response;
  try {
    response = await outboundFetch(endpoint, {
      headers: { Authorization: `Bearer ${secret.expose()}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(Number(provider.timeoutMs)),
    });
  } catch {
    return [];
  }
  if (!response.ok) {
    await response.body?.cancel();
    return [];
  }
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(await response.arrayBuffer());
    if (raw.length > MAX_MODEL_RESPONSE_BYTES) {
      return [];
    }
    const parsed = ModelsResponseSerde.decode(raw);
    return parsed.data
      .map(model => normalizeProviderModelId(provider.providerId, model.id))
      .filter(id => id !== '' && Buffer.byteLength(id) <= 240);
  } catch {
    return [];
  }
}

const MODEL_FETCH_RETRY_DELAY_MS = 250;

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

async function fetchModelEndpointWithRetry(
  url: URL | string,
  headers: Readonly<Record<string, string>>,
  timeoutMs: number,
  options?: { readonly retryHttp5xx?: boolean },
): Promise<Response> {
  const deadlineMs = Date.now() + Math.max(1000, timeoutMs);
  for (let attempt = 0; attempt < 2; attempt++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new AiError('Timeout', `访问 ${typeof url === 'string' ? new URL(url).host : url.host} 超时`);
    }
    const signal = AbortSignal.timeout(remainingMs);
    try {
      const response = await outboundFetch(url, {
        headers,
        redirect: 'manual',
        signal,
      });
      if (
        attempt === 0
        && options?.retryHttp5xx === true
        && response.status >= 500
        && response.status <= 599
        && deadlineMs - Date.now() > MODEL_FETCH_RETRY_DELAY_MS + 1000
      ) {
        await response.body?.cancel();
        await sleepMs(MODEL_FETCH_RETRY_DELAY_MS);
        continue;
      }
      return response;
    } catch (cause) {
      if (isOutboundHeaderInputError(cause)) {
        throw new AiError('InvalidInput', 'API key 包含无法用于 HTTP 请求头的非法字符或换行，请重新粘贴后重试');
      }
      if (
        attempt === 0
        && isRetryableOutboundTransportError(cause, signal)
        && deadlineMs - Date.now() > MODEL_FETCH_RETRY_DELAY_MS + 1000
      ) {
        await sleepMs(MODEL_FETCH_RETRY_DELAY_MS);
        continue;
      }
      const safeDetail = describeOutboundError(cause, url);
      throw new AiError(isOutboundTimeoutError(cause) ? 'Timeout' : 'TemporaryUnavailable', safeDetail);
    }
  }
  throw new AiError('TemporaryUnavailable');
}

export interface FetchModelsOptions {
  readonly providerLimitsCacheFile?: string | null;
}

async function fetchGeminiNativeModels(
  provider: LlmProviderConfig,
  secret: ProviderSecret,
  options?: FetchModelsOptions,
): Promise<LlmProviderModels | null> {
  const trimmedBase = provider.baseUrl.replace(/\/+$/u, '');
  if (!/\/openai$/u.test(trimmedBase)) {
    return null;
  }
  const restRoot = trimmedBase.replace(/\/openai$/u, '');
  const compatPromise = fetchOpenAiCompatibleModelIds(provider, secret);
  const collected: GeminiNativeModelEntry[] = [];
  let pageToken: string | null = null;
  try {
    for (let page = 0; page < 5; page++) {
      const url = new URL(`${restRoot}/models`);
      url.searchParams.set('pageSize', '1000');
      if (pageToken !== null && pageToken !== '') {
        url.searchParams.set('pageToken', pageToken);
      }
      const response = await fetchModelEndpointWithRetry(
        url,
        { 'x-goog-api-key': secret.expose() },
        Number(provider.timeoutMs),
        { retryHttp5xx: page === 0 },
      );
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 && page === 0) {
          return null;
        }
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
        parsed = GeminiNativeModelsResponseSerde.decode(raw);
      } catch {
        return page === 0 ? null : (() => { throw new AiError('Provider', 'invalid_response'); })();
      }
      collected.push(...parsed.models);
      if (parsed.nextPageToken === null || trim(parsed.nextPageToken) === '') {
        break;
      }
      pageToken = trim(parsed.nextPageToken);
    }
  } catch (cause) {
    await compatPromise.catch(() => []);
    throw cause;
  }
  const compatIds = await compatPromise;
  const nonGenerativeIds = new Set<string>();
  const seen = new Set<string>();
  const candidates: RawGeminiCandidate[] = [];
  for (const entry of collected) {
    const id = normalizeProviderModelId('gemini', entry.name);
    if (id === '' || Buffer.byteLength(id) > 240) {
      continue;
    }
    const methods = entry.supportedGenerationMethods;
    if (methods !== null && !methods.includes('generateContent')) {
      nonGenerativeIds.add(id);
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const displayName = entry.displayName !== null && trim(entry.displayName) !== ''
      ? trim(entry.displayName)
      : id;
    const description = entry.description !== null ? trim(entry.description) : '';
    const contextTokens = entry.inputTokenLimit !== null && entry.inputTokenLimit > 0n
      ? entry.inputTokenLimit
      : null;
    const outputTokens = entry.outputTokenLimit !== null && entry.outputTokenLimit > 0n
      ? entry.outputTokenLimit
      : null;
    candidates.push({
      id,
      displayName,
      description,
      thinking: entry.thinking === true,
      contextTokens,
      outputTokens,
    });
  }
  for (const compatId of compatIds) {
    if (seen.has(compatId) || nonGenerativeIds.has(compatId) || compatId.includes('embedding')) {
      continue;
    }
    seen.add(compatId);
    candidates.push({
      id: compatId,
      displayName: compatId,
      description: '',
      thinking: false,
      contextTokens: null,
      outputTokens: null,
    });
  }
  candidates.sort(compareDynamicGeminiCandidates);
  const displayNameCounts = new Map<string, number>();
  for (const item of candidates) {
    displayNameCounts.set(item.displayName, (displayNameCounts.get(item.displayName) ?? 0) + 1);
  }
  const models: LlmModelDescriptor[] = candidates.map(item => {
    const reasoning = resolveGeminiReasoningProfile(item.id, item.thinking, item.outputTokens);
    return {
      id: item.id,
      displayName: (displayNameCounts.get(item.displayName) ?? 0) > 1 && item.displayName !== item.id
        ? `${item.displayName} (${item.id})`
        : item.displayName,
      description: item.description,
      isDefault: false,
      defaultReasoningEffort: reasoning.defaultReasoningEffort,
      supportedReasoningEfforts: reasoning.supportedReasoningEfforts,
      supportsFastMode: false,
      contextWindowTokens: item.contextTokens,
      contextWindowSource: item.contextTokens !== null ? 'provider_catalog' : null,
    };
  });
  const limitsCacheFile = options?.providerLimitsCacheFile ?? null;
  if (limitsCacheFile !== null) {
    await writeProviderModelLimits(
      limitsCacheFile,
      provider.providerId,
      candidates.map(item => ({
        modelId: item.id,
        contextWindowTokens: item.contextTokens,
        outputTokenLimit: item.outputTokens,
      })),
    ).catch(() => { /* Provider limits cache is best effort. */ });
  }
  return {
    providerId: provider.providerId,
    models,
    catalog: null,
  };
}

export async function fetchModels(
  provider: LlmProviderConfig,
  secret: ProviderSecret,
  options?: FetchModelsOptions,
): Promise<LlmProviderModels> {
  if (provider.providerId === 'gemini') {
    const nativeModels = await fetchGeminiNativeModels(provider, secret, options);
    if (nativeModels !== null) {
      return nativeModels;
    }
  }
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/models`;
  const response = await fetchModelEndpointWithRetry(
    endpoint,
    { Authorization: `Bearer ${secret.expose()}` },
    Number(provider.timeoutMs),
    { retryHttp5xx: true },
  );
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
  const ids = [...new Set(parsed.data.map(model => normalizeProviderModelId(provider.providerId, model.id)).filter(id => id !== '' && Buffer.byteLength(id) <= 240))].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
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

async function hasProviderTransportColumns(connection: Connection): Promise<boolean> {
  const columns = (await connection.all("pragma table_info('llm_provider_configs')", []) as SqlRow[])
    .map(row => text(row, 'name'));
  return columns.includes('auth_mode') && columns.includes('protocol');
}

export async function loadStoredProviders(connection: Connection): Promise<Map<string, StoredProviderConfig>> {
  const hasTransport = await hasProviderTransportColumns(connection);
  const query = hasTransport
    ? 'select provider_id, enabled, base_url, timeout_ms, auth_mode, protocol from llm_provider_configs'
    : 'select provider_id, enabled, base_url, timeout_ms from llm_provider_configs';
  return new Map((await connection.all(query, []) as SqlRow[]).map(row => [
    text(row, 'provider_id'),
    {
      enabled: boolean(row, 'enabled'),
      baseUrl: text(row, 'base_url'),
      timeoutMs: integer(row, 'timeout_ms'),
      authMode: hasTransport ? optionalText(row, 'auth_mode') : null,
      protocol: hasTransport ? optionalText(row, 'protocol') : null,
    },
  ]));
}

async function providerConfig(entry: ProviderCatalogEntry, stored: StoredProviderConfig | undefined, credentials: JsonCredentialStore): Promise<LlmProviderConfig> {
  const spec = resolveProviderTransportSpec(entry, stored?.authMode ?? null, stored?.protocol ?? null);
  const storedBaseUrl = trim(stored?.baseUrl ?? '');
  const usesDefaultBaseUrl = storedBaseUrl === '';
  const summary = spec.authMode === 'api-key' ? await credentials.summary(entry.id) : null;
  return {
    providerId: entry.id,
    displayName: entry.displayName,
    authMode: spec.authMode,
    protocol: spec.protocol,
    modelKinds: entry.modelKinds,
    defaultBaseUrls: spec.defaultBaseUrls,
    baseUrl: usesDefaultBaseUrl ? spec.defaultBaseUrls[0] ?? '' : storedBaseUrl,
    usesDefaultBaseUrl,
    enabled: stored?.enabled ?? false,
    timeoutMs: stored?.timeoutMs ?? (entry.id === 'openai' || entry.id === 'gemini' ? 120000n : 60000n),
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
    normalizeProviderModelId(draft.selection.providerId, draft.selection.modelId),
    normalizedReasoningEffort(draft.selection.providerId, draft.selection.reasoningEffort),
  ]);
}

function normalizedReasoningEffort(providerId: string, input: string | null): string | null {
  const value = input === null ? null : trim(input) || null;
  if (providerId === 'openai') {
    if (value !== null && !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)) {
      throw new AiError('InvalidInput', 'OpenAI reasoning effort 无效');
    }
    return value;
  }
  if (providerId === 'gemini') {
    if (value !== null && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(value)) {
      throw new AiError('InvalidInput', 'Gemini reasoning effort 无效');
    }
    return value;
  }
  return null;
}

export async function resolveModelSelection(connection: Connection, taskKind: string, override: LlmModelSelectionDraft | null): Promise<LlmModelSelection> {
  if (override !== null) {
    const modelId = normalizeProviderModelId(override.providerId, override.modelId);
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
  return {
    ...selection,
    modelId: normalizeProviderModelId(selection.providerId, selection.modelId),
  };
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
  const expected =
    providerId === 'deepseek'
      ? parsed.hostname === 'api.deepseek.com'
      : providerId === 'qwen'
        ? parsed.hostname.endsWith('.aliyuncs.com')
        : providerId === 'openai'
          ? (parsed.hostname === 'api.openai.com' || parsed.hostname.endsWith('.openai.com'))
          : providerId === 'gemini' && (parsed.hostname === 'generativelanguage.googleapis.com' || parsed.hostname.endsWith('.googleapis.com'));
  if (parsed.protocol !== 'https:' || !expected || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new AiError('InvalidInput', 'Provider Base URL 必须是目录所允许的无凭据 HTTPS 地址');
  }
}

function httpError(status: number): AiError {
  const code = status === 401 || status === 403
    ? 'authentication'
    : status === 402
      ? 'insufficient_balance'
      : status === 429
        ? 'rate_limited'
        : status >= 500 && status <= 599
          ? 'temporary_unavailable'
          : 'invalid_request';
  return new AiError('Model', { code, cause: `HTTP ${status}` });
}
