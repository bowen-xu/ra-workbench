import {
  isBaseDictionaryWord, isDictionaryQuery, isValidDictionarySlot, MAX_DICTIONARY_CHECK_WORDS,
  normalizeDictionaryQuery, normalizeUserDictionaryWord, stripDictionaryWord, dictionaryEditDistance,
  type DictionaryCheckWordsResult, type DictionaryEntry, type DictionaryGateway,
  type DictionaryResult, type DictionarySuggestWordResult, type SpellCheckGateway,
  type UserDictionaryEntry, type UserDictionaryGateway,
} from "@research-assistant/core/dictionary";
import { getAppRuntime } from "../runtime/appRuntime";
import { invoke, isDesktopRuntime } from "../runtime/platformCore";
import {
  decodeBrowserSpellLexiconV3,
  decodeV3SpellFileMeta,
  gunzipBytes,
  type BrowserSpellLexiconV3,
} from "./spellLexiconV3";

export const DICTIONARY_NOT_INSTALLED_CODE = "DICTIONARY_NOT_INSTALLED";

let dictionaryGatewayCacheEpoch = 0;

/** Invalidates all renderer-side dictionary manifest/shard caches without holding gateway references. */
export function invalidateDictionaryGatewayCaches(): void {
  dictionaryGatewayCacheEpoch += 1;
}

export function isDictionaryNotInstalledError(error: unknown): boolean {
  if (isRecord(error) && (error.code === DICTIONARY_NOT_INSTALLED_CODE || error.code === "dictionary_not_installed")) {
    return true;
  }
  const message = typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : isRecord(error) && typeof error.message === "string"
        ? error.message
        : "";
  return message.includes("本地词库资源缺失");
}

function createDictionaryNotInstalledError(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: DICTIONARY_NOT_INSTALLED_CODE });
}

function extractInvokeErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.length > 0) return error;
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (isRecord(error) && typeof error.message === "string" && error.message.length > 0) return error.message;
  return fallback;
}

function isUnsupportedLookupCommandError(error: unknown, message: string): boolean {
  const code = isRecord(error) && typeof error.code === "string" ? error.code.toLowerCase() : "";
  const lower = message.toLowerCase();
  return code === "unknown_command"
    || code === "command_not_found"
    || lower.includes("unknown command")
    || lower.includes("unsupported command")
    || lower.includes("not implemented")
    || lower.includes("lookup_dictionary_word");
}

function isValidLookupResult(value: unknown): value is DictionaryResult {
  if (!isRecord(value) || typeof value.query !== "string" || !Array.isArray(value.entries)) return false;
  if (value.suggestions !== undefined && !Array.isArray(value.suggestions)) return false;
  return true;
}

async function fetchDictionaryAsset(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!isDesktopRuntime()) return globalThis.fetch(input, init);
  init?.signal?.throwIfAborted();
  const path = String(input);
  const prefix = "/dictionary/ecdict-v2/";
  if (!path.startsWith(prefix)) throw new Error("无效的词库资源路径。");
  const name = path.slice(prefix.length);
  let text: unknown;
  try { text = await invoke<unknown>("read_dictionary_asset", { name }); }
  catch (error) {
    const message = extractInvokeErrorMessage(error, "本地词库不可用，请重新准备词库。");
    if (isDictionaryNotInstalledError(error) || message.includes("本地词库资源缺失")) {
      throw createDictionaryNotInstalledError(message);
    }
    throw new Error(message);
  }
  init?.signal?.throwIfAborted();
  if (typeof text !== "string") throw new Error("本地词库响应格式无效。");
  return new Response(text);
}

interface DictionarySlot {
  readonly entries: readonly DictionaryEntry[];
  readonly lemmas: readonly string[];
  readonly variants: readonly string[];
}

interface Manifest {
  readonly format: number;
  readonly sharding: string;
  readonly files: Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>;
  readonly suggestions?: Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>;
}

function decodeFile(file: unknown): { readonly bytes: number; readonly sha256: string } {
  if (!isRecord(file) || !Number.isInteger(file.bytes) || typeof file.bytes !== "number" || file.bytes < 1 || file.bytes > 2_000_000
    || typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error("本地词库索引损坏。");
  return { bytes: file.bytes, sha256: file.sha256 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeManifest(value: unknown): Manifest {
  if (!isRecord(value) || value.format !== 1 || value.schema !== "entry-tuples-v1" || value.sharding !== "sha256-prefix-2" || !isRecord(value.files)) {
    throw new Error("本地词库版本不兼容，请重新准备词库。");
  }
  const files: Record<string, { bytes: number; sha256: string }> = {};
  for (const [key, file] of Object.entries(value.files)) {
    if (!/^[0-9a-f]{2}$/.test(key)) throw new Error("本地词库索引损坏。");
    files[key] = decodeFile(file);
  }
  let suggestions: Record<string, { bytes: number; sha256: string }> | undefined;
  if (value.suggestions !== undefined) {
    if (!isRecord(value.suggestions) || value.suggestions.schema !== "strip-and-spelling-v1" || !isRecord(value.suggestions.files)) throw new Error("本地模糊匹配索引损坏。");
    suggestions = {};
    for (const [name, file] of Object.entries(value.suggestions.files)) {
      if (!/^spelling-(0[3-9]|[12][0-9]|3[0-2])\.json$/.test(name)) throw new Error("本地模糊匹配索引名称无效。");
      suggestions[name] = decodeFile(file);
    }
  }
  return { format: 1, sharding: "sha256-prefix-2", files, ...(suggestions ? { suggestions } : {}) };
}

function decodeSlot(value: unknown): DictionarySlot {
  if (!isRecord(value) || !Array.isArray(value.e) || !Array.isArray(value.l)
    || value.l.length > 32 || !value.l.every(word => typeof word === "string" && word.length <= 200)) {
    throw new Error("本地词条数据损坏。");
  }
  if (value.s !== undefined && (!Array.isArray(value.s) || value.s.length > 32 || !value.s.every(word => typeof word === "string" && word.length <= 100))) throw new Error("本地形式匹配索引损坏。");
  const entries = value.e.map((entry: unknown): DictionaryEntry => {
    if (!Array.isArray(entry) || entry.length !== 5 || !entry.every(field => typeof field === "string")) throw new Error("本地词条数据损坏。");
    return { word: entry[0] as string, phonetic: entry[1] as string, translation: entry[2] as string,
      definition: entry[3] as string, exchange: entry[4] as string };
  });
  return { entries, lemmas: value.l as string[], variants: (value.s ?? []) as string[] };
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Bundled browser/native lexicon assets; at most four decoded shards per owner for lookup, key-set cache for batch check. */
export function createDictionaryGateway(
  fetchAsset?: typeof fetch,
  baseUrl?: string,
): DictionaryGateway<AbortSignal> & SpellCheckGateway<AbortSignal> {
  const override = fetchAsset === undefined && baseUrl === undefined
    ? getAppRuntime().gateways.getDictionaryGateway
    : undefined;
  const useDesktopCoreCommands = fetchAsset === undefined && baseUrl === undefined && override === undefined;
  const resolvedFetch = fetchAsset ?? fetchDictionaryAsset;
  const resolvedBaseUrl = baseUrl ?? "/dictionary/ecdict-v2/";
  const resolvedV3BaseUrl = baseUrl === undefined ? "/dictionary/ecdict-v3/" : undefined;
  let cacheEpoch = dictionaryGatewayCacheEpoch;
  let manifest: Manifest | undefined;
  let coreWords: ReadonlySet<string> | null | undefined;
  let v3SpellLexicon: BrowserSpellLexiconV3 | null | undefined;
  let v3SpellLexiconInFlight: Promise<BrowserSpellLexiconV3 | null> | undefined;
  const cache = new Map<string, Record<string, unknown>>();
  const keySetCache = new Map<string, { readonly base: ReadonlySet<string>; readonly expandedOnly: ReadonlySet<string> }>();
  const spellingCache = new Map<string, readonly (readonly [string, number])[]>();

  function ensureFreshCache(): number {
    if (cacheEpoch !== dictionaryGatewayCacheEpoch) {
      cacheEpoch = dictionaryGatewayCacheEpoch;
      manifest = undefined;
      coreWords = undefined;
      v3SpellLexicon = undefined;
      v3SpellLexiconInFlight = undefined;
      cache.clear();
      keySetCache.clear();
      spellingCache.clear();
    }
    return cacheEpoch;
  }

  async function loadOptionalV3SpellLexicon(signal?: AbortSignal): Promise<BrowserSpellLexiconV3 | null> {
    if (!resolvedV3BaseUrl || isDesktopRuntime()) return null;
    const epoch = ensureFreshCache();
    if (v3SpellLexicon !== undefined) return v3SpellLexicon;
    signal?.throwIfAborted();
    if (!v3SpellLexiconInFlight) {
      v3SpellLexiconInFlight = (async (): Promise<BrowserSpellLexiconV3 | null> => {
        try {
          const manifestResp = await resolvedFetch(`${resolvedV3BaseUrl}manifest.json`);
          if (!manifestResp.ok) {
            if (epoch === dictionaryGatewayCacheEpoch) v3SpellLexicon = null;
            return null;
          }
          const manifestBytes = new Uint8Array(await manifestResp.arrayBuffer());
          if (manifestBytes.length > 100_000) return null;
          const spellMeta = decodeV3SpellFileMeta(JSON.parse(new TextDecoder().decode(manifestBytes)) as unknown);
          if (!spellMeta) {
            if (epoch === dictionaryGatewayCacheEpoch) v3SpellLexicon = null;
            return null;
          }
          const gzResp = await resolvedFetch(`${resolvedV3BaseUrl}spell-lexicon.bin.gz`);
          if (!gzResp.ok) return null;
          const gzBytes = new Uint8Array(await gzResp.arrayBuffer());
          if (gzBytes.length !== spellMeta.bytes || (await digest(gzBytes)) !== spellMeta.sha256) {
            throw new Error("本地 v3 拼写词库校验失败，请重新准备词库。");
          }
          const rawBytes = await gunzipBytes(gzBytes);
          const decoded = decodeBrowserSpellLexiconV3(rawBytes);
          if (epoch === dictionaryGatewayCacheEpoch) v3SpellLexicon = decoded;
          return decoded;
        } catch {
          return null;
        } finally {
          if (epoch === dictionaryGatewayCacheEpoch) {
            v3SpellLexiconInFlight = undefined;
          }
        }
      })();
    }
    const loaded = await v3SpellLexiconInFlight;
    signal?.throwIfAborted();
    return loaded;
  }

  async function readAsset(path: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const response = await resolvedFetch(`${resolvedBaseUrl}${path}`, { ...(signal ? { signal } : {}) });
    if (!response.ok) {
      if (path === "manifest.json" && response.status === 404) {
        throw createDictionaryNotInstalledError("本地词库资源缺失，请重新准备词库。");
      }
      throw new Error("本地词库不可用，请重新准备词库后重试。");
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async function loadOptionalManifest(signal?: AbortSignal): Promise<Manifest | null> {
    const epoch = ensureFreshCache();
    if (manifest) return manifest;
    signal?.throwIfAborted();
    const response = await resolvedFetch(`${resolvedBaseUrl}manifest.json`, { ...(signal ? { signal } : {}) });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 100_000) throw new Error("本地词库索引过大。");
    const decoded = decodeManifest(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
    if (epoch === dictionaryGatewayCacheEpoch) manifest = decoded;
    return decoded;
  }

  async function loadCoreWords(loadedManifest: Manifest, signal?: AbortSignal): Promise<ReadonlySet<string> | null> {
    const epoch = ensureFreshCache();
    if (coreWords !== undefined) return coreWords;
    const suggestionFiles = loadedManifest.suggestions;
    if (!suggestionFiles || Object.keys(suggestionFiles).length === 0) {
      if (epoch === dictionaryGatewayCacheEpoch) coreWords = null;
      return null;
    }
    const core = new Set<string>();
    for (const [name, file] of Object.entries(suggestionFiles)) {
      signal?.throwIfAborted();
      const length = Number(name.slice(9, 11));
      const bytes = await readAsset(name, signal);
      if (bytes.length !== file.bytes || await digest(bytes) !== file.sha256) throw new Error("本地拼写候选索引校验失败，请重新准备词库。");
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(value) || value.length > 100_000 || !value.every(row => Array.isArray(row) && row.length === 2
        && typeof row[0] === "string" && /^[a-z]{3,32}$/.test(row[0]) && row[0].length === length && typeof row[1] === "number" && Number.isFinite(row[1]) && row[1] > 0)) {
        throw new Error("本地拼写候选索引格式无效。");
      }
      for (const row of value as [string, number][]) core.add(row[0]);
    }
    if (epoch === dictionaryGatewayCacheEpoch) coreWords = core;
    return core;
  }

  async function loadShardKeySet(
    loadedManifest: Manifest,
    key: string,
    signal?: AbortSignal,
  ): Promise<{ readonly base: ReadonlySet<string>; readonly expandedOnly: ReadonlySet<string> }> {
    const epoch = ensureFreshCache();
    const cached = keySetCache.get(key);
    if (cached) return cached;
    const file = loadedManifest.files[key];
    if (!file) {
      const empty = { base: new Set<string>(), expandedOnly: new Set<string>() };
      if (epoch === dictionaryGatewayCacheEpoch) keySetCache.set(key, empty);
      return empty;
    }
    const loadedCore = await loadCoreWords(loadedManifest, signal);
    const bytes = await readAsset(`${key}.json`, signal);
    if (bytes.length !== file.bytes || await digest(bytes) !== file.sha256) throw new Error("本地词库校验失败，请重新准备词库。");
    const decoded: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(decoded)) throw new Error("本地词库格式无效。");
    const base = new Set<string>();
    const expandedOnly = new Set<string>();
    for (const [word, entry] of Object.entries(decoded)) {
      if (!isValidDictionarySlot(entry)) continue;
      if (loadedCore === null || isBaseDictionaryWord(word, entry, loadedCore)) {
        base.add(word);
      } else {
        expandedOnly.add(word);
      }
    }
    const tiers = { base, expandedOnly };
    if (epoch === dictionaryGatewayCacheEpoch) keySetCache.set(key, tiers);
    return tiers;
  }

  async function slot(word: string, signal?: AbortSignal): Promise<DictionarySlot | undefined> {
    signal?.throwIfAborted();
    const epoch = ensureFreshCache();
    let activeManifest = manifest;
    if (!activeManifest) {
      const bytes = await readAsset("manifest.json", signal);
      if (bytes.length > 100_000) throw new Error("本地词库索引过大。");
      activeManifest = decodeManifest(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
      if (epoch === dictionaryGatewayCacheEpoch) manifest = activeManifest;
    }
    const key = (await digest(new TextEncoder().encode(word))).slice(0, 2);
    const file = activeManifest.files[key];
    if (!file) return undefined;
    let data = epoch === dictionaryGatewayCacheEpoch ? cache.get(key) : undefined;
    if (!data) {
      const bytes = await readAsset(`${key}.json`, signal);
      if (bytes.length !== file.bytes || await digest(bytes) !== file.sha256) throw new Error("本地词库校验失败，请重新准备词库。");
      const decoded: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!isRecord(decoded)) throw new Error("本地词库格式无效。");
      data = decoded;
    }
    signal?.throwIfAborted();
    if (epoch === dictionaryGatewayCacheEpoch) {
      cache.delete(key);
      cache.set(key, data);
      if (cache.size > 4) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    return Object.hasOwn(data, word) ? decodeSlot(data[word]) : undefined;
  }

  async function spellingRows(length: number, signal?: AbortSignal): Promise<readonly (readonly [string, number])[]> {
    const epoch = ensureFreshCache();
    const name = `spelling-${String(length).padStart(2, "0")}.json`, file = manifest?.suggestions?.[name];
    if (!file) return [];
    let rows = spellingCache.get(name);
    if (!rows) {
      const bytes = await readAsset(name, signal);
      if (bytes.length !== file.bytes || await digest(bytes) !== file.sha256) throw new Error("本地拼写候选索引校验失败，请重新准备词库。");
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(value) || value.length > 100_000 || !value.every(row => Array.isArray(row) && row.length === 2
        && typeof row[0] === "string" && /^[a-z]{3,32}$/.test(row[0]) && row[0].length === length && typeof row[1] === "number" && Number.isFinite(row[1]) && row[1] > 0)) throw new Error("本地拼写候选索引格式无效。");
      rows = value as [string, number][];
    }
    signal?.throwIfAborted();
    if (epoch === dictionaryGatewayCacheEpoch) {
      spellingCache.delete(name); spellingCache.set(name, rows);
      if (spellingCache.size > 4) { const oldest = spellingCache.keys().next().value; if (oldest !== undefined) spellingCache.delete(oldest); }
    }
    return rows;
  }

  async function suggest(
    query: string,
    match: DictionarySlot | undefined,
    entries: readonly DictionaryEntry[],
    signal?: AbortSignal,
    maximumOverride?: number,
  ): Promise<NonNullable<DictionaryResult["suggestions"]>> {
    const maximum = maximumOverride ?? (entries.length > 0 ? 3 : 8);
    const excluded = new Set([query, ...entries.map(entry => normalizeDictionaryQuery(entry.word))]);
    const stripped = stripDictionaryWord(query);
    const form = stripped === query ? match : await slot(stripped, signal);
    const forms = [...new Set([...(form?.entries.map(entry => normalizeDictionaryQuery(entry.word)) ?? []), ...(form?.variants ?? [])])]
      .filter(word => !excluded.has(word) && isDictionaryQuery(word) && stripDictionaryWord(word) === stripped).sort();
    const result: { word: string; kind: "form" | "spelling" }[] = forms.slice(0, maximum).map(word => ({ word, kind: "form" }));
    const spellingTarget = /^[a-z]{3,32}$/.test(query) ? query : (maximumOverride !== undefined && /^[a-z]{3,32}$/.test(stripped) ? stripped : "");
    if (result.length >= maximum || !spellingTarget) return result;
    const limit = spellingTarget.length >= 7 ? 2 : 1;
    const candidates: { word: string; distance: number; rank: number }[] = [];
    let inspected = 0;
    const scanDistance = async (maxDist: number): Promise<void> => {
      for (let length = Math.max(3, spellingTarget.length - maxDist); length <= Math.min(32, spellingTarget.length + maxDist); length++) {
        for (const [word, rank] of await spellingRows(length, signal)) {
          const distance = dictionaryEditDistance(spellingTarget, word, maxDist);
          if (distance <= maxDist && !excluded.has(word) && !forms.includes(word)) candidates.push({ word, distance, rank });
          // Cooperatively yield so selection replacement can cancel a large scan.
          if (++inspected % 2048 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
        }
      }
    };
    await scanDistance(limit);
    if (maximumOverride !== undefined && candidates.length === 0 && limit === 1 && spellingTarget.length >= 5) {
      await scanDistance(2);
    }
    candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, "en"));
    result.push(...candidates.slice(0, maximum - result.length).map(candidate => ({ word: candidate.word, kind: "spelling" as const })));
    signal?.throwIfAborted();
    return result;
  }

  return {
    async lookup(text, signal): Promise<DictionaryResult> {
      signal?.throwIfAborted();
      if (override) return signal === undefined ? override.lookup(text) : override.lookup(text, signal);
      const query = normalizeDictionaryQuery(text);
      if (!isDictionaryQuery(query)) throw new Error("请选择一个英文单词或短语。");
      if (useDesktopCoreCommands && isDesktopRuntime()) {
        try {
          const result = await invoke<unknown>("lookup_dictionary_word", { word: query });
          signal?.throwIfAborted();
          if (!isValidLookupResult(result)) throw new Error("本地词库响应格式无效。");
          return result.suggestions === undefined
            ? { query: result.query, entries: result.entries, suggestions: [] }
            : result;
        } catch (error) {
          signal?.throwIfAborted();
          const message = extractInvokeErrorMessage(error, "本地词库不可用，请重新准备词库。");
          if (isDictionaryNotInstalledError(error) || message.includes("本地词库资源缺失")) {
            throw createDictionaryNotInstalledError(message);
          }
          if (!isUnsupportedLookupCommandError(error, message)) {
            throw new Error(message);
          }
          // Fall back to legacy ecdict-v2 shard reads when Core does not expose lookup_dictionary_word.
        }
      }
      const match = await slot(query, signal);
      const entries = [...(match?.entries ?? [])];
      for (const lemma of match?.lemmas ?? []) {
        if (lemma === query) continue;
        const base = await slot(lemma, signal);
        for (const entry of base?.entries ?? []) {
          if (!entries.some(item => item.word === entry.word && item.translation === entry.translation && item.definition === entry.definition)) entries.push(entry);
        }
      }
      signal?.throwIfAborted();
      return { query, entries, suggestions: await suggest(query, match, entries, signal) };
    },
    async checkWords(words, signal): Promise<DictionaryCheckWordsResult> {
      signal?.throwIfAborted();
      if (override?.checkWords) return signal === undefined ? override.checkWords(words) : override.checkWords(words, signal);
      const unique: string[] = [];
      const seen = new Set<string>();
      for (const raw of words) {
        if (typeof raw !== "string") continue;
        const normalized = normalizeDictionaryQuery(raw);
        if (!normalized || normalized.length > 100 || seen.has(normalized)) continue;
        seen.add(normalized);
        unique.push(normalized);
      }
      if (unique.length === 0) {
        if (useDesktopCoreCommands && isDesktopRuntime()) {
          return invoke<DictionaryCheckWordsResult>("check_dictionary_words", { words: [] });
        }
        const loadedV3 = await loadOptionalV3SpellLexicon(signal);
        if (loadedV3) return { unknown: [], extended: [], available: true };
        const loadedManifest = await loadOptionalManifest(signal);
        return { unknown: [], extended: [], available: loadedManifest !== null };
      }
      if (useDesktopCoreCommands && isDesktopRuntime()) {
        const unknown: string[] = [];
        const extended: string[] = [];
        for (let offset = 0; offset < unique.length; offset += MAX_DICTIONARY_CHECK_WORDS) {
          signal?.throwIfAborted();
          const batch = unique.slice(offset, offset + MAX_DICTIONARY_CHECK_WORDS);
          const response = await invoke<DictionaryCheckWordsResult>("check_dictionary_words", { words: batch });
          signal?.throwIfAborted();
          if (!response.available) return { unknown: [], extended: [], available: false };
          unknown.push(...response.unknown);
          if (response.extended) extended.push(...response.extended);
        }
        return { unknown, extended, available: true };
      }
      const loadedV3 = await loadOptionalV3SpellLexicon(signal);
      if (loadedV3) {
        const unknown: string[] = [];
        const extended: string[] = [];
        for (const word of unique) {
          const tier = loadedV3.classifyWord(word);
          if (tier === "unknown") unknown.push(word);
          else if (tier === "expanded") extended.push(word);
        }
        return { unknown, extended, available: true };
      }
      const loadedManifest = await loadOptionalManifest(signal);
      if (!loadedManifest) return { unknown: [], extended: [], available: false };
      const buckets = new Map<string, string[]>();
      const encoder = new TextEncoder();
      for (const word of unique) {
        const key = (await digest(encoder.encode(word))).slice(0, 2);
        let bucket = buckets.get(key);
        if (!bucket) { bucket = []; buckets.set(key, bucket); }
        bucket.push(word);
      }
      const baseKnown = new Set<string>();
      const expandedOnly = new Set<string>();
      for (const [key, bucketWords] of buckets) {
        signal?.throwIfAborted();
        const tiers = await loadShardKeySet(loadedManifest, key, signal);
        for (const word of bucketWords) {
          if (tiers.base.has(word)) baseKnown.add(word);
          else if (tiers.expandedOnly.has(word)) expandedOnly.add(word);
        }
      }
      return {
        unknown: unique.filter(word => !baseKnown.has(word) && !expandedOnly.has(word)),
        extended: unique.filter(word => expandedOnly.has(word)),
        available: true,
      };
    },
    async suggestWord(word, options, signal): Promise<DictionarySuggestWordResult> {
      signal?.throwIfAborted();
      if (override?.suggestWord) {
        if (signal !== undefined) return override.suggestWord(word, options, signal);
        return options === undefined ? override.suggestWord(word) : override.suggestWord(word, options);
      }
      const query = normalizeDictionaryQuery(word);
      const limit = options?.limit === undefined ? 6 : Math.max(1, Math.min(16, Math.trunc(options.limit)));
      if (!query || query.length > 100) return { word: query, suggestions: [], available: true };
      if (useDesktopCoreCommands && isDesktopRuntime()) {
        const response = await invoke<DictionarySuggestWordResult>("suggest_dictionary_word", { word: query, limit });
        signal?.throwIfAborted();
        return response;
      }
      const loadedV3 = await loadOptionalV3SpellLexicon(signal);
      if (loadedV3) {
        const stripped = stripDictionaryWord(query);
        const spellingTarget = /^[a-z]{3,32}$/u.test(query)
          ? query
          : /^[a-z]{3,32}$/u.test(stripped)
            ? stripped
            : "";
        if (!spellingTarget) return { word: query, suggestions: [], available: true };
        const maxDist = spellingTarget.length >= 7 ? 2 : 1;
        const candidates: { word: string; distance: number; rank: number }[] = [];
        const scanV3Distance = (distLimit: number): void => {
          for (
            let length = Math.max(3, spellingTarget.length - distLimit);
            length <= Math.min(32, spellingTarget.length + distLimit);
            length += 1
          ) {
            for (const [candidateWord, rank] of loadedV3.getRankedBucket(length)) {
              if (candidateWord === query) continue;
              const distance = dictionaryEditDistance(spellingTarget, candidateWord, distLimit);
              if (distance <= distLimit) {
                candidates.push({ word: candidateWord, distance, rank });
              }
            }
          }
        };
        scanV3Distance(maxDist);
        if (candidates.length === 0 && maxDist === 1 && spellingTarget.length >= 5) {
          scanV3Distance(2);
        }
        candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, "en"));
        signal?.throwIfAborted();
        return {
          word: query,
          suggestions: candidates.slice(0, limit).map((item) => ({ word: item.word, kind: "spelling" as const })),
          available: true,
        };
      }
      const loadedManifest = await loadOptionalManifest(signal);
      if (!loadedManifest) return { word: query, suggestions: [], available: false };
      const match = await slot(query, signal);
      const suggestions = await suggest(query, match, [], signal, limit);
      return { word: query, suggestions, available: true };
    },
  };
}

const USER_DICTIONARY_STORAGE_KEY = "ra.core.userDictionary.v1";

function readBrowserUserDictionary(storage: Storage | undefined, memory: Map<string, UserDictionaryEntry>): Map<string, UserDictionaryEntry> {
  if (!storage) return new Map(memory);
  try {
    const raw = storage.getItem(USER_DICTIONARY_STORAGE_KEY);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const entries = new Map<string, UserDictionaryEntry>();
    for (const item of parsed) {
      if (!isRecord(item) || typeof item.word !== "string" || typeof item.normalized !== "string" || typeof item.createdAt !== "string") continue;
      entries.set(item.normalized, { word: item.word, normalized: item.normalized, createdAt: item.createdAt });
    }
    return entries;
  } catch {
    return new Map();
  }
}

function writeBrowserUserDictionary(
  storage: Storage | undefined,
  memory: Map<string, UserDictionaryEntry>,
  entries: Map<string, UserDictionaryEntry>,
): void {
  const sorted = [...entries.values()].sort((a, b) => a.normalized.localeCompare(b.normalized, "en"));
  if (!storage) {
    memory.clear();
    for (const entry of sorted) memory.set(entry.normalized, entry);
    return;
  }
  storage.setItem(USER_DICTIONARY_STORAGE_KEY, JSON.stringify(sorted));
}

/** Domain-neutral user personal dictionary backed by Core SQLite on desktop and runtime Storage in browser preview. */
export function createUserDictionaryGateway(storageOverride?: Storage): UserDictionaryGateway {
  const memory = new Map<string, UserDictionaryEntry>();
  const resolveStorage = (): Storage | undefined => {
    if (storageOverride) return storageOverride;
    try {
      const runtimeStorage = getAppRuntime().storage;
      if (runtimeStorage && typeof runtimeStorage.getItem === "function" && typeof runtimeStorage.setItem === "function") {
        return runtimeStorage;
      }
    } catch { /* fallback to localStorage */ }
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : undefined;
  };

  return {
    async list(): Promise<readonly UserDictionaryEntry[]> {
      if (!storageOverride && isDesktopRuntime()) {
        return invoke<readonly UserDictionaryEntry[]>("list_user_dictionary_words", {});
      }
      const entries = readBrowserUserDictionary(resolveStorage(), memory);
      return [...entries.values()].sort((a, b) => a.normalized.localeCompare(b.normalized, "en"));
    },
    async add(word: string): Promise<UserDictionaryEntry> {
      const parsed = normalizeUserDictionaryWord(word);
      if (!parsed) throw new Error("词条长度或格式无效");
      if (!storageOverride && isDesktopRuntime()) {
        return invoke<UserDictionaryEntry>("add_user_dictionary_word", { word: parsed.display });
      }
      const storage = resolveStorage();
      const entries = readBrowserUserDictionary(storage, memory);
      const existing = entries.get(parsed.normalized);
      const entry: UserDictionaryEntry = {
        word: parsed.display,
        normalized: parsed.normalized,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      entries.set(parsed.normalized, entry);
      writeBrowserUserDictionary(storage, memory, entries);
      return entry;
    },
    async remove(word: string): Promise<boolean> {
      const parsed = normalizeUserDictionaryWord(word);
      if (!parsed) throw new Error("词条长度或格式无效");
      if (!storageOverride && isDesktopRuntime()) {
        return invoke<boolean>("remove_user_dictionary_word", { word: parsed.normalized });
      }
      const storage = resolveStorage();
      const entries = readBrowserUserDictionary(storage, memory);
      if (!entries.delete(parsed.normalized)) return false;
      writeBrowserUserDictionary(storage, memory, entries);
      return true;
    },
  };
}

let cachedUserDictionaryGateway: UserDictionaryGateway | undefined;

export function getUserDictionaryGateway(): UserDictionaryGateway {
  cachedUserDictionaryGateway ??= createUserDictionaryGateway();
  return cachedUserDictionaryGateway;
}
