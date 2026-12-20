// Original core/ai/model_metadata.rs. UI alias enrichment and exact execution capacity remain separate.
import { randomUUID } from 'node:crypto';
import { open, mkdir, stat, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { AppHandle } from '../runtime/app-handle.mts';
import type { LlmModelDescriptor, LlmProviderModels } from './model.mts';
import { AiError } from './error.mts';
import { outboundFetch } from './provider/system-proxy.mts';
import { parseJson, stringifyJson, field } from './sql-values.mts';

const MODELS_URL = 'https://models.opencode.ai/api.json';
const CACHE_FILE = 'llm-model-metadata/models-opencode-ai.json';
const PROVIDER_LIMITS_FILE = 'llm-model-metadata/provider-model-limits.json';
const CACHE_FRESHNESS = 5 * 60 * 1000;
const REQUEST_TIMEOUT = 10000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_PROVIDER_LIMITS_BYTES = 2 * 1024 * 1024;
const MAX_TOKEN_LIMIT = 9223372036854775807n;

export interface ResolvedContextWindow {
  readonly tokens: bigint;
  readonly source: string;
}

export interface ProviderModelLimitEntry {
  readonly modelId: string;
  readonly contextWindowTokens: bigint | null;
  readonly outputTokenLimit: bigint | null;
}

export interface CachedExactModelLimits {
  readonly contextWindow: ResolvedContextWindow | null;
  readonly outputTokenLimit: bigint | null;
}

export async function enrichModels(app: AppHandle, providerModels: LlmProviderModels): Promise<LlmProviderModels> {
  const catalog = await loadCatalog(app);
  return catalog === null ? providerModels : {
    ...providerModels,
    models: providerModels.models.map(model => applyContextWindow(providerModels.providerId, model, catalog)),
  };
}

function applyContextWindow(providerId: string, model: LlmModelDescriptor, catalog: JsonValue): LlmModelDescriptor {
  if (model.contextWindowTokens !== null)
    return model;
  const resolved = resolveContextWindow(providerId, model.id, catalog);
  return resolved === null ? model : {
    ...model,
    contextWindowTokens: resolved.tokens,
    contextWindowSource: resolved.source,
  };
}

async function loadCatalog(app: AppHandle): Promise<JsonValue | null> {
  const filename = await cachePath(app);
  if (filename === null)
    return null;
  if (await cacheIsFresh(filename)) {
    try {
      return await readCatalog(filename);
    } catch { /* Fetch if the fresh cache is invalid. */ }
  }
  try {
    const [bytes, catalog] = await fetchCatalog();
    try {
      await writeCacheAtomically(filename, bytes);
    } catch { /* Cache is best effort. */ }
    return catalog;
  } catch {
    try {
      return await readCatalog(filename);
    } catch {
      return null;
    }
  }
}

async function fetchCatalog(): Promise<readonly [Uint8Array, JsonValue]> {
  let lastError = new AiError('TemporaryUnavailable');
  for (let attempt = 0; attempt <= 2; attempt++) {
    let response: Response;
    try {
      response = await outboundFetch(MODELS_URL, { redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
    } catch (cause) {
      lastError = new AiError(cause instanceof Error && cause.name === 'TimeoutError' ? 'Timeout' : 'TemporaryUnavailable');
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      lastError = new AiError('TemporaryUnavailable');
      continue;
    }
    const length = response.headers.get('content-length');
    if (length !== null && BigInt(length) > BigInt(MAX_RESPONSE_BYTES)) {
      await response.body?.cancel();
      throw new AiError('Provider', 'invalid_response');
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new AiError('Provider', 'invalid_response');
    }
    if (bytes.length > MAX_RESPONSE_BYTES) {
      throw new AiError('Provider', 'invalid_response');
    }
    let catalog: JsonValue;
    try {
      catalog = parseJson(new TextDecoder().decode(bytes));
    } catch {
      throw new AiError('Provider', 'invalid_response');
    }
    if (!catalogSchemaValid(catalog)) {
      throw new AiError('Provider', 'invalid_response');
    }
    return [bytes, catalog];
  }
  throw lastError;
}

export function cachePath(app: AppHandle): string | null {
  try {
    return path.join(app.appCacheDirectory(), CACHE_FILE);
  } catch {
    return null;
  }
}

export function providerLimitsCachePath(app: AppHandle): string | null {
  try {
    return path.join(app.appCacheDirectory(), PROVIDER_LIMITS_FILE);
  } catch {
    return null;
  }
}

export function providerLimitsPathForMetadataCache(metadataCachePath: string): string {
  return path.join(path.dirname(metadataCachePath), path.basename(PROVIDER_LIMITS_FILE));
}

async function cacheIsFresh(filename: string): Promise<boolean> {
  try {
    const age = Date.now() - (await stat(filename)).mtimeMs;
    return age >= 0 && age < CACHE_FRESHNESS;
  } catch {
    return false;
  }
}

export async function readCatalog(filename: string): Promise<JsonValue> {
  let bytes: Uint8Array;
  try {
    const file = await open(filename, 'r');
    try {
      const buffer = Buffer.alloc(MAX_RESPONSE_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (read.bytesRead === 0)
          break;
        size += read.bytesRead;
      }
      bytes = buffer.subarray(0, size);
    } finally {
      await file.close();
    }
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  if (bytes.length > MAX_RESPONSE_BYTES) {
    throw new AiError('Provider', 'invalid_response');
  }
  let value: JsonValue;
  try {
    value = parseJson(new TextDecoder().decode(bytes));
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
  if (!catalogSchemaValid(value)) {
    throw new AiError('Provider', 'invalid_response');
  }
  return value;
}

export async function cachedExactContextWindow(filename: string, model: ModelIdentity): Promise<ResolvedContextWindow | null> {
  return (await cachedExactModelLimits(filename, model)).contextWindow;
}

export async function cachedExactOutputLimit(filename: string, model: ModelIdentity): Promise<bigint | null> {
  return (await cachedExactModelLimits(filename, model)).outputTokenLimit;
}

export async function cachedExactModelLimits(filename: string, model: ModelIdentity): Promise<CachedExactModelLimits> {
  if (model.revision !== null) {
    return { contextWindow: null, outputTokenLimit: null };
  }
  const providerLimits = await cachedProviderModelLimits(providerLimitsPathForMetadataCache(filename), model);
  let catalogContext: ResolvedContextWindow | null = null;
  let catalogOutput: bigint | null = null;
  try {
    const catalog = await readCatalog(filename);
    const contextTokens = uniqueLimit(limitCandidates(model.providerId, model.modelId, catalog, 'context'));
    if (contextTokens !== null) {
      catalogContext = { tokens: contextTokens, source: 'models_dev' };
    }
    catalogOutput = uniqueLimit(limitCandidates(model.providerId, model.modelId, catalog, 'output'));
  } catch {
    // Catalog cache is optional when provider-native limits exist or before first refresh.
  }
  return {
    contextWindow: providerLimits?.contextWindow ?? catalogContext,
    outputTokenLimit: providerLimits?.outputTokenLimit ?? catalogOutput,
  };
}

function positiveTokenLimit(value: JsonValue | undefined): bigint | null {
  if (typeof value === 'bigint' && value > 0n && value <= MAX_TOKEN_LIMIT) {
    return value;
  }
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && BigInt(value) <= MAX_TOKEN_LIMIT) {
    return BigInt(value);
  }
  return null;
}

async function readProviderLimitsFile(filename: string): Promise<Record<string, Record<string, { contextWindowTokens?: bigint; outputTokenLimit?: bigint }>> | null> {
  let bytes: Uint8Array;
  try {
    const file = await open(filename, 'r');
    try {
      const buffer = Buffer.alloc(MAX_PROVIDER_LIMITS_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (read.bytesRead === 0)
          break;
        size += read.bytesRead;
      }
      bytes = buffer.subarray(0, size);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
  if (bytes.length > MAX_PROVIDER_LIMITS_BYTES) {
    return null;
  }
  let parsed: JsonValue;
  try {
    parsed = parseJson(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (field(parsed, 'schemaVersion') !== 1n && field(parsed, 'schemaVersion') !== 1) {
    return null;
  }
  const providersValue = field(parsed, 'providers');
  if (providersValue === null || providersValue === undefined || typeof providersValue !== 'object' || Array.isArray(providersValue)) {
    return null;
  }
  const providers: Record<string, Record<string, { contextWindowTokens?: bigint; outputTokenLimit?: bigint }>> = {};
  for (const [providerId, modelsValue] of Object.entries(providersValue)) {
    if (modelsValue === null || typeof modelsValue !== 'object' || Array.isArray(modelsValue)) {
      continue;
    }
    const models: Record<string, { contextWindowTokens?: bigint; outputTokenLimit?: bigint }> = {};
    for (const [modelId, entryValue] of Object.entries(modelsValue)) {
      const contextWindowTokens = positiveTokenLimit(field(entryValue, 'contextWindowTokens'));
      const outputTokenLimit = positiveTokenLimit(field(entryValue, 'outputTokenLimit'));
      if (contextWindowTokens !== null || outputTokenLimit !== null) {
        models[modelId] = {
          ...(contextWindowTokens !== null ? { contextWindowTokens } : {}),
          ...(outputTokenLimit !== null ? { outputTokenLimit } : {}),
        };
      }
    }
    if (Object.keys(models).length > 0) {
      providers[providerId] = models;
    }
  }
  return providers;
}

export async function cachedProviderModelLimits(filename: string, model: ModelIdentity): Promise<CachedExactModelLimits | null> {
  if (model.revision !== null) {
    return null;
  }
  const providers = await readProviderLimitsFile(filename);
  const entry = providers?.[model.providerId]?.[model.modelId];
  if (entry === undefined) {
    return null;
  }
  return {
    contextWindow: entry.contextWindowTokens !== undefined
      ? { tokens: entry.contextWindowTokens, source: 'provider_catalog' }
      : null,
    outputTokenLimit: entry.outputTokenLimit ?? null,
  };
}

export async function writeProviderModelLimits(filename: string, providerId: string, entries: readonly ProviderModelLimitEntry[]): Promise<void> {
  const normalized: Record<string, Record<string, bigint>> = {};
  for (const entry of entries) {
    const id = entry.modelId.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    if (id.length === 0) {
      continue;
    }
    const context = entry.contextWindowTokens !== null && entry.contextWindowTokens > 0n && entry.contextWindowTokens <= MAX_TOKEN_LIMIT
      ? entry.contextWindowTokens
      : null;
    const output = entry.outputTokenLimit !== null && entry.outputTokenLimit > 0n && entry.outputTokenLimit <= MAX_TOKEN_LIMIT
      ? entry.outputTokenLimit
      : null;
    if (context === null && output === null) {
      continue;
    }
    const record: Record<string, bigint> = {};
    if (context !== null) {
      record.contextWindowTokens = context;
    }
    if (output !== null) {
      record.outputTokenLimit = output;
    }
    normalized[id] = record;
  }
  if (Object.keys(normalized).length === 0) {
    return;
  }
  const existing = (await readProviderLimitsFile(filename)) ?? {};
  const providersPayload: Record<string, Record<string, Record<string, bigint>>> = {};
  for (const [existingProvider, existingModels] of Object.entries(existing)) {
    const copied: Record<string, Record<string, bigint>> = {};
    for (const [modelId, limits] of Object.entries(existingModels)) {
      const record: Record<string, bigint> = {};
      if (limits.contextWindowTokens !== undefined) {
        record.contextWindowTokens = limits.contextWindowTokens;
      }
      if (limits.outputTokenLimit !== undefined) {
        record.outputTokenLimit = limits.outputTokenLimit;
      }
      if (Object.keys(record).length > 0) {
        copied[modelId] = record;
      }
    }
    if (Object.keys(copied).length > 0) {
      providersPayload[existingProvider] = copied;
    }
  }
  providersPayload[providerId] = normalized;
  const bytes = new TextEncoder().encode(stringifyJson({
    schemaVersion: 1n,
    providers: providersPayload,
  }));
  if (bytes.length > MAX_PROVIDER_LIMITS_BYTES) {
    return;
  }
  await writeCacheAtomically(filename, bytes);
}

function catalogSchemaValid(value: JsonValue): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 && Object.values(value).every(provider => {
    const models = field(provider, 'models');
    return models !== null && models !== undefined && typeof models === 'object' && !Array.isArray(models);
  });
}

export async function writeCacheAtomically(filename: string, bytes: Uint8Array): Promise<void> {
  const parent = path.dirname(filename);
  try {
    await mkdir(parent, { recursive: true });
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  const temporary = path.join(parent, `.models-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes);
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  try {
    await rename(temporary, filename);
  } catch {
    await rm(temporary, { force: true }).catch(() => { });
    throw new AiError('TemporaryUnavailable');
  }
}

export function resolveContextWindow(providerId: string, modelId: string, catalog: JsonValue): ResolvedContextWindow | null {
  const id = modelId.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  let tokens = uniqueLimit(limitCandidates(providerId, id, catalog, 'context'));
  if (tokens === null) {
    const base = stripDateSuffix(id);
    if (base !== null) {
      tokens = uniqueLimit(limitCandidates(providerId, base, catalog, 'context'));
    }
  }
  return tokens === null ? null : { tokens, source: 'models_dev' };
}

function limitCandidates(providerId: string, modelId: string, catalog: JsonValue, limitField: 'context' | 'output'): bigint[] {
  const values: bigint[] = [];
  for (const provider of catalogProviderIds(providerId)) {
    const tokens = positiveTokenLimit(field(field(field(field(field(catalog, provider), 'models'), modelId), 'limit'), limitField));
    if (tokens !== null) {
      values.push(tokens);
    }
  }
  return values;
}

function uniqueLimit(values: readonly bigint[]): bigint | null {
  const unique = new Set(values);
  return unique.size === 1 ? [...unique][0]! : null;
}

function catalogProviderIds(providerId: string): readonly string[] {
  switch (providerId) {
    case 'openai': return ['openai'];
    case 'deepseek': return ['deepseek'];
    case 'qwen': return ['alibaba', 'alibaba-cn', 'llmgateway'];
    case 'gemini': return ['google', 'google-vertex'];
    default: return [];
  }
}

function stripDateSuffix(modelId: string): string | null {
  return /-\d{4}-\d{2}-\d{2}$/.test(modelId) ? modelId.slice(0, -11) : null;
}
