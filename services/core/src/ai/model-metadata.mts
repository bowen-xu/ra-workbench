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
import { parseJson, field } from './sql-values.mts';

const MODELS_URL = 'https://models.opencode.ai/api.json';
const CACHE_FILE = 'llm-model-metadata/models-opencode-ai.json';
const CACHE_FRESHNESS = 5 * 60 * 1000;
const REQUEST_TIMEOUT = 10000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface ResolvedContextWindow {
  readonly tokens: bigint;
  readonly source: string;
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
  if (model.revision !== null)
    return null;
  let catalog: JsonValue;
  try {
    catalog = await readCatalog(filename);
  } catch {
    return null;
  }
  const tokens = uniqueContext(contextCandidates(model.providerId, model.modelId, catalog));
  return tokens === null ? null : { tokens, source: 'models_dev' };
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
  let tokens = uniqueContext(contextCandidates(providerId, id, catalog));
  if (tokens === null) {
    const base = stripDateSuffix(id);
    if (base !== null) {
      tokens = uniqueContext(contextCandidates(providerId, base, catalog));
    }
  }
  return tokens === null ? null : { tokens, source: 'models_dev' };
}

function contextCandidates(providerId: string, modelId: string, catalog: JsonValue): bigint[] {
  const values: bigint[] = [];
  for (const provider of catalogProviderIds(providerId)) {
    const tokens = field(field(field(field(field(catalog, provider), 'models'), modelId), 'limit'), 'context');
    if (typeof tokens === 'bigint' && tokens > 0n && tokens <= 9223372036854775807n) {
      values.push(tokens);
    } else if (typeof tokens === 'number' && Number.isInteger(tokens) && tokens > 0 && BigInt(tokens) <= 9223372036854775807n) {
      values.push(BigInt(tokens));
    }
  }
  return values;
}

function uniqueContext(values: readonly bigint[]): bigint | null {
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
