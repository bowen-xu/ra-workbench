import { getAppStorage } from "../../runtime/appStorage";
import type { LlmModelDescriptor, LlmProviderId } from "@research-assistant/core/ai";
import { decodeLlmProviderModels } from "../../services/aiDecoders";
import { announceLlmModelCatalogChanged } from "./llmConfigurationEvents";

const CACHE_KEY = "research-assistant:llm-model-catalog:v4";
const SCHEMA_VERSION = 3;
export const LLM_MODEL_CATALOG_FRESH_TTL_MS = 6 * 60 * 60 * 1000;

type ModelsByProvider = Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>>;

export interface CachedLlmModelsEntry {
  readonly models: readonly LlmModelDescriptor[];
  readonly refreshedAt: string;
}

interface PersistedCatalog {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly providers: Partial<Record<LlmProviderId, CachedLlmModelsEntry>>;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function modelBelongsToProvider(providerId: LlmProviderId, model: LlmModelDescriptor): boolean {
  const id = model.id.toLowerCase();
  switch (providerId as string) {
    case "openai":
      return !id.includes("qwen") && !id.includes("qvq") && !id.includes("deepseek") && !id.includes("gemini");
    case "qwen":
    case "deepseek":
    case "gemini":
      return true;
    default:
      return true;
  }
}

function readCatalog(): PersistedCatalog {
  const empty: PersistedCatalog = { schemaVersion: SCHEMA_VERSION, providers: {} };
  try {
    const raw = getAppStorage().getItem(CACHE_KEY);
    if (raw === null) return empty;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return empty;
    const record = value as Record<string, unknown>;
    if (record.schemaVersion !== SCHEMA_VERSION || typeof record.providers !== "object" || record.providers === null) return empty;
    const providers: PersistedCatalog["providers"] = {};
    // ChatGPT caches belong to the authenticated native account scope. A
    // provider-only browser cache must never bypass that identity/TTL check.
    for (const providerId of ["deepseek", "qwen", "gemini"] as unknown as readonly LlmProviderId[]) {
      const entry = (record.providers as Record<string, unknown>)[providerId];
      if (typeof entry !== "object" || entry === null) continue;
      const candidate = entry as Record<string, unknown>;
      if (!Array.isArray(candidate.models) || !isString(candidate.refreshedAt)) continue;
      const models = decodeLlmProviderModels({ providerId, models: candidate.models })?.models;
      if (models === undefined) continue;
      const compatibleModels = models
        .filter((model) => modelBelongsToProvider(providerId, model));
      if (compatibleModels.length === 0) continue;
      providers[providerId] = {
        models: compatibleModels,
        refreshedAt: candidate.refreshedAt,
      };
    }
    return { schemaVersion: SCHEMA_VERSION, providers };
  } catch {
    return empty;
  }
}

function writeCatalog(catalog: PersistedCatalog): void {
  try {
    getAppStorage().setItem(CACHE_KEY, JSON.stringify(catalog));
  } catch {
    // Model discovery still works when storage is unavailable; only cross-view reuse is lost.
  }
}

export function readCachedLlmModelsEntry(providerId: LlmProviderId): CachedLlmModelsEntry | undefined {
  return readCatalog().providers[providerId];
}

export function isCachedLlmModelsFresh(
  providerId: LlmProviderId,
  ttlMs = LLM_MODEL_CATALOG_FRESH_TTL_MS,
): boolean {
  const entry = readCachedLlmModelsEntry(providerId);
  if (!entry) return false;
  const refreshedAtMs = Date.parse(entry.refreshedAt);
  if (!Number.isFinite(refreshedAtMs)) return false;
  const age = Date.now() - refreshedAtMs;
  return age >= 0 && age <= ttlMs;
}

export function readCachedLlmModels(providerId: LlmProviderId): readonly LlmModelDescriptor[] | undefined {
  return readCachedLlmModelsEntry(providerId)?.models;
}

export function readAllCachedLlmModels(): ModelsByProvider {
  const catalog = readCatalog();
  return Object.fromEntries(Object.entries(catalog.providers).map(([providerId, entry]) => [providerId, entry?.models])) as ModelsByProvider;
}

export function cacheLlmModels(providerId: LlmProviderId, models: readonly LlmModelDescriptor[]): void {
  if (providerId === "openai") {
    removeCachedLlmModels(providerId);
    return;
  }
  const current = readCatalog();
  const compatibleModels = models.filter((model) => modelBelongsToProvider(providerId, model));
  if (compatibleModels.length === 0) {
    if (!(providerId in current.providers)) return;
    const { [providerId]: _removed, ...providers } = current.providers;
    writeCatalog({ schemaVersion: SCHEMA_VERSION, providers });
    announceLlmModelCatalogChanged(providerId);
    return;
  }
  writeCatalog({
    schemaVersion: SCHEMA_VERSION,
    providers: {
      ...current.providers,
      [providerId]: { models: compatibleModels, refreshedAt: new Date(Date.now()).toISOString() },
    },
  });
  announceLlmModelCatalogChanged(providerId);
}

export function removeCachedLlmModels(providerId: LlmProviderId): void {
  const current = readCatalog();
  if (!(providerId in current.providers)) return;
  const { [providerId]: _removed, ...providers } = current.providers;
  writeCatalog({ schemaVersion: SCHEMA_VERSION, providers });
  announceLlmModelCatalogChanged(providerId);
}

export function clearAllCachedLlmModels(): void {
  const current = readCatalog();
  if (Object.keys(current.providers).length === 0) return;
  writeCatalog({ schemaVersion: SCHEMA_VERSION, providers: {} });
  announceLlmModelCatalogChanged();
}
