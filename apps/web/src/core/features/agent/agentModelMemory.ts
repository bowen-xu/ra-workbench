import type { LlmModelSelection, LlmProviderId, LlmReasoningEffort } from "@research-assistant/core/ai";
import { getAppStorage } from "../../runtime/appStorage";

const LAST_MODEL_KEY_PREFIX = "research-assistant:agent-last-model:v1:";
const CONVERSATION_MODELS_KEY = "research-assistant:agent-conversation-models:v1";
const MAX_CONVERSATION_ENTRIES = 200;
const fallbackMemory = new Map<string, string>();

function readStorageItem(key: string): string | null {
  try {
    const storage = getAppStorage();
    if (storage && typeof storage.getItem === "function") {
      return storage.getItem(key);
    }
  } catch {
    // Fall back to in-process memory when storage is unavailable.
  }
  return fallbackMemory.get(key) ?? null;
}

function writeStorageItem(key: string, value: string): void {
  fallbackMemory.set(key, value);
  try {
    const storage = getAppStorage();
    if (storage && typeof storage.setItem === "function") {
      storage.setItem(key, value);
    }
  } catch {
    // Keep in-process fallback when storage is unavailable.
  }
}

const VALID_PROVIDER_IDS = new Set<string>(["deepseek", "qwen", "openai", "gemini"]);
const VALID_REASONING_EFFORTS = new Set<string>(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const VALID_SERVICE_TIERS = new Set<string>(["fast", "default"]);

interface StoredConversationModelEntry {
  readonly selection: LlmModelSelection;
  readonly updatedAt: number;
}

type StoredConversationModelsMap = Record<string, StoredConversationModelEntry>;

function parseStoredSelection(raw: unknown): LlmModelSelection | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const providerId = record.providerId;
  const modelId = record.modelId;
  if (typeof providerId !== "string" || !VALID_PROVIDER_IDS.has(providerId)) return undefined;
  if (typeof modelId !== "string" || modelId.trim() === "") return undefined;
  const reasoningEffort = record.reasoningEffort;
  const serviceTier = record.serviceTier;
  if (reasoningEffort !== undefined && (typeof reasoningEffort !== "string" || !VALID_REASONING_EFFORTS.has(reasoningEffort))) {
    return undefined;
  }
  if (serviceTier !== undefined && (typeof serviceTier !== "string" || !VALID_SERVICE_TIERS.has(serviceTier))) {
    return undefined;
  }
  return {
    providerId: providerId as LlmProviderId,
    modelId: modelId.trim(),
    ...(typeof reasoningEffort === "string" ? { reasoningEffort: reasoningEffort as LlmReasoningEffort } : {}),
    ...(providerId === "openai" && typeof serviceTier === "string" ? { serviceTier: serviceTier as "fast" | "default" } : {}),
  };
}

export function readLastUsedModelSelection(route: string): LlmModelSelection | undefined {
  if (!route) return undefined;
  try {
    const raw = readStorageItem(`${LAST_MODEL_KEY_PREFIX}${route}`);
    if (raw === null) return undefined;
    return parseStoredSelection(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export function writeLastUsedModelSelection(route: string, selection: LlmModelSelection): void {
  if (!route) return;
  writeStorageItem(`${LAST_MODEL_KEY_PREFIX}${route}`, JSON.stringify(selection));
}

function readConversationModelsMap(): StoredConversationModelsMap {
  try {
    const raw = readStorageItem(CONVERSATION_MODELS_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: StoredConversationModelsMap = {};
    for (const [convId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!convId || typeof entry !== "object" || entry === null) continue;
      const rec = entry as Record<string, unknown>;
      const selection = parseStoredSelection(rec.selection);
      if (!selection) continue;
      const updatedAt = typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0;
      out[convId] = { selection, updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

export function readConversationModelSelection(conversationId: string | null | undefined): LlmModelSelection | undefined {
  if (!conversationId) return undefined;
  return readConversationModelsMap()[conversationId]?.selection;
}

export function writeConversationModelSelection(
  conversationId: string | null | undefined,
  selection: LlmModelSelection,
): void {
  if (!conversationId) return;
  const map = readConversationModelsMap();
  map[conversationId] = { selection, updatedAt: Date.now() };
  const entries = Object.entries(map);
  if (entries.length > MAX_CONVERSATION_ENTRIES) {
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed: StoredConversationModelsMap = Object.fromEntries(entries.slice(0, MAX_CONVERSATION_ENTRIES));
    writeStorageItem(CONVERSATION_MODELS_KEY, JSON.stringify(trimmed));
    return;
  }
  writeStorageItem(CONVERSATION_MODELS_KEY, JSON.stringify(map));
}
