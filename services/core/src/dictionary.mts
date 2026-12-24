// Original core/dictionary.rs. Only immutable fixed dictionary assets are addressable.
import {createHash} from 'node:crypto';
import path from 'node:path';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {OwnedTask} from './runtime-plugins/native/owned-task.mts';
import {DictionaryV3Engine} from './dictionary-v3.mts';

export interface ImmutableDictionaryAssets {
  get(relativePath: string): {readonly bytes: Uint8Array} | null | Promise<{readonly bytes: Uint8Array} | null>;
  /** Optional physical path resolver for verified local dictionary files (used for readonly SQLite v3). */
  resolveLocalPath?(relativePath: string): string | null | Promise<string | null>;
}

export const MAX_DICTIONARY_CHECK_WORDS = 4096;
const DEFAULT_SUGGESTION_LIMIT = 6;
const MAX_SUGGESTION_LIMIT = 16;
const MAX_SPELLING_BUCKETS_CACHED = 16;
const MAX_MANIFEST_BYTES = 100_000;
const MAX_ASSET_BYTES = 2_000_000;

export interface CheckDictionaryWordsResult {
  readonly unknown: readonly string[];
  readonly extended: readonly string[];
  readonly available: boolean;
}

export interface DictionarySuggestionWire {
  readonly word: string;
  readonly kind: 'form' | 'spelling';
}

export interface DictionaryEntryWire {
  readonly word: string;
  readonly phonetic: string;
  readonly translation: string;
  readonly definition: string;
  readonly exchange: string;
}

export interface LookupDictionaryWordResult {
  readonly query: string;
  readonly entries: readonly DictionaryEntryWire[];
  readonly suggestions: readonly DictionarySuggestionWire[];
}

export interface SuggestDictionaryWordResult {
  readonly word: string;
  readonly suggestions: readonly DictionarySuggestionWire[];
  readonly available: boolean;
}

export const CheckDictionaryWordsResultSerde = defineSerde<CheckDictionaryWordsResult>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    unknown: {shape: {kind: 'array', item: {kind: 'string'}}},
    extended: {shape: {kind: 'array', item: {kind: 'string'}}},
    available: {shape: {kind: 'bool'}},
  },
});

export const DictionarySuggestionWireSerde = defineSerde<DictionarySuggestionWire>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    word: {shape: {kind: 'string'}},
    kind: {shape: {kind: 'string'}},
  },
});

export const DictionaryEntryWireSerde = defineSerde<DictionaryEntryWire>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    word: {shape: {kind: 'string'}},
    phonetic: {shape: {kind: 'string'}},
    translation: {shape: {kind: 'string'}},
    definition: {shape: {kind: 'string'}},
    exchange: {shape: {kind: 'string'}},
  },
});

export const LookupDictionaryWordResultSerde = defineSerde<LookupDictionaryWordResult>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    query: {shape: {kind: 'string'}},
    entries: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DictionaryEntryWireSerde.shape}}},
    suggestions: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DictionarySuggestionWireSerde.shape}}},
  },
});

export const SuggestDictionaryWordResultSerde = defineSerde<SuggestDictionaryWordResult>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    word: {shape: {kind: 'string'}},
    suggestions: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DictionarySuggestionWireSerde.shape}}},
    available: {shape: {kind: 'bool'}},
  },
});

interface ManifestFile {
  readonly bytes: number;
  readonly sha256: string;
}

interface DictionaryManifest {
  readonly files: Readonly<Record<string, ManifestFile>>;
  readonly suggestions?: Readonly<Record<string, ManifestFile>>;
}

interface ShardWordTiers {
  readonly base: ReadonlySet<string>;
  readonly expandedOnly: ReadonlySet<string>;
}

interface LexiconCache {
  v3Checked?: boolean;
  v3Engine?: DictionaryV3Engine | null;
  manifest?: DictionaryManifest;
  coreWords?: ReadonlySet<string> | null;
  readonly shardKeys: Map<string, ShardWordTiers>;
  readonly spellingBuckets: Map<string, readonly (readonly [string, number])[]>;
}

const lexiconCaches = new WeakMap<ImmutableDictionaryAssets, LexiconCache>();

/**
 * Synchronously closes any open readonly SQLite handle for `ecdict-v3`
 * associated with `assets`. Must be called before deleting or atomically
 * swapping the local dictionary directory.
 */
export function closeDictionaryV3Handle(assets: ImmutableDictionaryAssets): void {
  const cache = lexiconCaches.get(assets);
  if (!cache) return;
  if (cache.v3Engine) {
    cache.v3Engine.close();
    cache.v3Engine = null;
  }
  cache.v3Checked = false;
}

export function invalidateDictionaryCache(assets: ImmutableDictionaryAssets): void {
  closeDictionaryV3Handle(assets);
  lexiconCaches.delete(assets);
}

function getLexiconCache(assets: ImmutableDictionaryAssets): LexiconCache {
  let cache = lexiconCaches.get(assets);
  if (!cache) {
    cache = {shardKeys: new Map(), spellingBuckets: new Map()};
    lexiconCaches.set(assets, cache);
  }
  return cache;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function shardPrefix(word: string): string {
  return sha256Hex(word).slice(0, 2);
}

function normalizeWordQuery(text: string): string {
  return text.normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–]/g, '-')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizeLookupQuery(text: string): string {
  return text.normalize('NFKC')
    .replace(/([a-z])-\s*\n\s*([a-z])/gi, '$1$2')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–]/g, '-')
    .trim()
    .replace(/^[\s“”"'([{.,:;!?]+|[\s“”"'\])}.,:;!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function stripWord(word: string): string {
  return word.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}

function isLexiconQuery(word: string): boolean {
  return word.length > 0 && word.length <= 100 && word.split(' ').length <= 6
    && /^[a-z0-9][a-z0-9 '\-./()]*$/i.test(word);
}

/** Banded optimal-string-alignment distance (Damerau-Levenshtein with adjacent transposition). */
function editDistance(left: string, right: string, limit: number): number {
  if (!left || !right) return Math.min(Math.max(left.length, right.length), limit + 1);
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  const width = right.length + 1;
  let earlier = new Uint16Array(width).fill(limit + 1);
  let previous = Uint16Array.from({length: width}, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = new Uint16Array(width).fill(limit + 1);
    current[0] = i;
    let best = limit + 1;
    for (let j = Math.max(1, i - limit); j <= Math.min(right.length, i + limit); j++) {
      let distance = Math.min(
        (previous[j] ?? limit + 1) + 1,
        (current[j - 1] ?? limit + 1) + 1,
        (previous[j - 1] ?? limit + 1) + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        distance = Math.min(distance, (earlier[j - 2] ?? limit + 1) + 1);
      }
      current[j] = distance;
      best = Math.min(best, distance);
    }
    if (best > limit) return limit + 1;
    earlier = previous;
    previous = current;
  }
  return Math.min(previous[right.length] ?? limit + 1, limit + 1);
}

function decodeManifestFile(file: unknown): ManifestFile {
  if (!isRecord(file) || !Number.isInteger(file.bytes) || typeof file.bytes !== 'number'
    || file.bytes < 1 || file.bytes > MAX_ASSET_BYTES
    || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(file.sha256)) {
    throw '本地词库索引损坏';
  }
  return {bytes: file.bytes, sha256: file.sha256};
}

function decodeManifest(value: unknown): DictionaryManifest {
  if (!isRecord(value) || value.format !== 1 || value.schema !== 'entry-tuples-v1'
    || value.sharding !== 'sha256-prefix-2' || !isRecord(value.files)) {
    throw '本地词库版本不兼容，请重新准备词库';
  }
  const files: Record<string, ManifestFile> = {};
  for (const [key, file] of Object.entries(value.files)) {
    if (!/^[0-9a-f]{2}$/u.test(key)) throw '本地词库索引损坏';
    files[key] = decodeManifestFile(file);
  }
  let suggestions: Record<string, ManifestFile> | undefined;
  if (value.suggestions !== undefined) {
    if (!isRecord(value.suggestions) || value.suggestions.schema !== 'strip-and-spelling-v1'
      || !isRecord(value.suggestions.files)) {
      throw '本地模糊匹配索引损坏';
    }
    suggestions = {};
    for (const [name, file] of Object.entries(value.suggestions.files)) {
      if (!/^spelling-(0[3-9]|[12][0-9]|3[0-2])\.json$/u.test(name)) throw '本地模糊匹配索引名称无效';
      suggestions[name] = decodeManifestFile(file);
    }
  }
  return {files, ...(suggestions ? {suggestions} : {})};
}

/**
 * Determine whether an ECDICT slot represents a real lexicon word:
 * - Has explicit reverse inflection links (`l.length > 0`), OR
 * - Has at least one entry tuple in `e` with non-empty translation, definition, or exchange.
 * Excludes strip-only variant buckets (`e: [], l: [], s: [...]`) and empty-shell rows.
 */
export function isValidDictionarySlot(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.e) || !Array.isArray(value.l)) return false;
  if (value.l.length > 0) return true;
  for (const entry of value.e) {
    if (!Array.isArray(entry) || entry.length < 5) continue;
    const translation = typeof entry[2] === 'string' ? entry[2].trim() : '';
    const definition = typeof entry[3] === 'string' ? entry[3].trim() : '';
    const exchange = typeof entry[4] === 'string' ? entry[4].trim() : '';
    if (translation.length > 0 || definition.length > 0 || exchange.length > 0) return true;
  }
  return false;
}

export function validateAssetName(name: string): void {const bytes = Buffer.byteLength(name), spelling = bytes === 16 && name.startsWith('spelling-') && name.endsWith('.json') && /^[0-9]{2}$/u.test(name.slice(9, 11)) && Number(name.slice(9, 11)) >= 3 && Number(name.slice(9, 11)) <= 32, shard = bytes === 7 && /^[0-9a-f]{2}\.json$/u.test(name); if (name !== 'manifest.json' && !shard && !spelling) throw '无效的词库资源名称';}

function formatAssetReadError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  const sanitized = raw.replace(/\s+/g, ' ').trim().slice(0, 160);
  return sanitized ? `无法读取本地词库（${sanitized}）` : '无法读取本地词库';
}

function formatV3Error(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  if (raw.includes('CHECKSUM_MISMATCH')) return '本地词库校验失败，请重新准备词库';
  if (/DICTIONARY_V3_(CORRUPT|INVALID|TRUNCATED|TRAILING|BLOCK_|SLOT_|WORD_INDEX_|MANIFEST_|UNSUPPORTED_)/u.test(raw)) {
    return '本地词库数据损坏，请重新准备词库';
  }
  return formatAssetReadError(cause);
}

async function loadV3Engine(
  assets: ImmutableDictionaryAssets,
  cache: LexiconCache,
): Promise<DictionaryV3Engine | null> {
  if (cache.v3Checked) {
    if (cache.v3Engine && !cache.v3Engine.isClosed) return cache.v3Engine;
    if (cache.v3Engine === null) return null;
  }
  if (typeof assets.resolveLocalPath !== 'function') {
    cache.v3Checked = true;
    cache.v3Engine = null;
    return null;
  }
  let manifestPath: string | null;
  try {
    manifestPath = await assets.resolveLocalPath('dictionary/ecdict-v3/manifest.json');
  } catch (cause) {
    throw formatAssetReadError(cause);
  }
  if (manifestPath === null) {
    cache.v3Checked = true;
    cache.v3Engine = null;
    return null;
  }
  try {
    const engine = DictionaryV3Engine.open(path.dirname(manifestPath));
    cache.v3Checked = true;
    cache.v3Engine = engine;
    return engine;
  } catch (cause) {
    throw formatV3Error(cause);
  }
}

export async function readDictionaryAsset(assets: ImmutableDictionaryAssets, name: string): Promise<string> {
  validateAssetName(name); const task = new OwnedTask(async () => {const asset = await assets.get(`dictionary/ecdict-v2/${name}`); if (asset === null) return {Err: '本地词库资源缺失，请重新准备词库'} as const; if (asset.bytes.byteLength > MAX_ASSET_BYTES) return {Err: '本地词库资源大小无效'} as const; try {return {Ok: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(asset.bytes)} as const;} catch {return {Err: '本地词库编码无效'} as const;}}); let result; try {result = await task.take();} catch (cause) {throw formatAssetReadError(cause);} if ('Err' in result) throw result.Err; return result.Ok;
}

async function readVerifiedAssetJson(
  assets: ImmutableDictionaryAssets,
  name: string,
  expected?: ManifestFile,
): Promise<unknown | null> {
  validateAssetName(name);
  const task = new OwnedTask(async () => {
    const asset = await assets.get(`dictionary/ecdict-v2/${name}`);
    if (asset === null) return {Ok: null} as const;
    if (asset.bytes.byteLength > MAX_ASSET_BYTES) return {Err: '本地词库资源大小无效'} as const;
    if (expected && (asset.bytes.byteLength !== expected.bytes || sha256Hex(asset.bytes) !== expected.sha256)) {
      return {Err: '本地词库校验失败，请重新准备词库'} as const;
    }
    try {
      const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(asset.bytes);
      return {Ok: JSON.parse(text) as unknown} as const;
    } catch {
      return {Err: '本地词库格式无效'} as const;
    }
  });
  let result;
  try { result = await task.take(); } catch (cause) { throw formatAssetReadError(cause); }
  if ('Err' in result) throw result.Err;
  return result.Ok;
}

async function loadManifest(assets: ImmutableDictionaryAssets, cache: LexiconCache): Promise<DictionaryManifest | null> {
  if (cache.manifest) return cache.manifest;
  let asset: {readonly bytes: Uint8Array} | null;
  try {
    asset = await assets.get('dictionary/ecdict-v2/manifest.json');
  } catch (cause) {
    throw formatAssetReadError(cause);
  }
  if (asset === null) return null;
  if (asset.bytes.byteLength > MAX_MANIFEST_BYTES) throw '本地词库索引过大';
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(asset.bytes));
  } catch {
    throw '本地词库索引损坏';
  }
  const manifest = decodeManifest(parsed);
  cache.manifest = manifest;
  return manifest;
}

const CORE_TWO_LETTER_WORDS = new Set([
  'al', 'am', 'an', 'as', 'at', 'be', 'by', 'cf', 'do', 'dr', 'eg', 'et', 'ex',
  'go', 'he', 'hi', 'id', 'ie', 'if', 'in', 'is', 'it', 'me', 'mr', 'ms', 'mu',
  'my', 'no', 'nu', 'of', 'oh', 'ok', 'on', 'or', 'ox', 'pi', 're', 'so', 'to',
  'up', 'us', 'vs', 'we', 'xi',
]);

const IRREGULAR_CONTRACTION_STEMS: Readonly<Record<string, string>> = {
  "won't": 'will',
  "can't": 'can',
  "shan't": 'shall',
  "ain't": 'be',
};

const CONTRACTION_PATTERN = /^([a-z]+)(?:n't|'re|'ve|'ll|'d|'m|'s)$/u;

function isBaseLexiconSlot(word: string, slot: unknown, coreWords: ReadonlySet<string>): boolean {
  if (coreWords.has(word) || CORE_TWO_LETTER_WORDS.has(word)) return true;
  if (isRecord(slot) && Array.isArray(slot.l)) {
    for (const lemma of slot.l) {
      if (typeof lemma === 'string' && (coreWords.has(lemma) || CORE_TWO_LETTER_WORDS.has(lemma))) return true;
    }
  }
  const irregularStem = IRREGULAR_CONTRACTION_STEMS[word];
  if (irregularStem !== undefined && (coreWords.has(irregularStem) || CORE_TWO_LETTER_WORDS.has(irregularStem))) return true;
  const match = CONTRACTION_PATTERN.exec(word);
  if (match) {
    const stem = match[1]!;
    if (coreWords.has(stem) || CORE_TWO_LETTER_WORDS.has(stem)) return true;
  }
  return false;
}

async function loadCoreWordSet(
  assets: ImmutableDictionaryAssets,
  cache: LexiconCache,
  manifest: DictionaryManifest,
): Promise<ReadonlySet<string> | null> {
  if (cache.coreWords !== undefined) return cache.coreWords;
  const suggestionFiles = manifest.suggestions;
  if (!suggestionFiles || Object.keys(suggestionFiles).length === 0) {
    cache.coreWords = null;
    return null;
  }
  const core = new Set<string>();
  for (const [name, file] of Object.entries(suggestionFiles)) {
    const length = Number(name.slice(9, 11));
    const decoded = await readVerifiedAssetJson(assets, name, file);
    if (decoded === null) throw '本地拼写候选索引缺失，请重新准备词库';
    if (!Array.isArray(decoded) || decoded.length > 100_000 || !decoded.every(row => Array.isArray(row) && row.length === 2
      && typeof row[0] === 'string' && /^[a-z]{3,32}$/u.test(row[0]) && row[0].length === length
      && typeof row[1] === 'number' && Number.isFinite(row[1]) && row[1] > 0)) {
      throw '本地拼写候选索引格式无效';
    }
    for (const row of decoded as readonly (readonly [string, number])[]) {
      core.add(row[0]);
    }
  }
  cache.coreWords = core;
  return core;
}

async function loadShardKeySet(
  assets: ImmutableDictionaryAssets,
  cache: LexiconCache,
  manifest: DictionaryManifest,
  key: string,
): Promise<ShardWordTiers> {
  const existing = cache.shardKeys.get(key);
  if (existing) return existing;
  const file = manifest.files[key];
  if (!file) {
    const empty: ShardWordTiers = {base: new Set<string>(), expandedOnly: new Set<string>()};
    cache.shardKeys.set(key, empty);
    return empty;
  }
  const coreWords = await loadCoreWordSet(assets, cache, manifest);
  const decoded = await readVerifiedAssetJson(assets, `${key}.json`, file);
  if (decoded === null) throw '本地词库资源缺失，请重新准备词库';
  if (!isRecord(decoded)) throw '本地词库格式无效';
  const base = new Set<string>();
  const expandedOnly = new Set<string>();
  for (const [word, slot] of Object.entries(decoded)) {
    if (!isValidDictionarySlot(slot)) continue;
    if (coreWords === null || isBaseLexiconSlot(word, slot, coreWords)) {
      base.add(word);
    } else {
      expandedOnly.add(word);
    }
  }
  const tiers: ShardWordTiers = {base, expandedOnly};
  cache.shardKeys.set(key, tiers);
  return tiers;
}

async function loadSpellingBucket(
  assets: ImmutableDictionaryAssets,
  cache: LexiconCache,
  manifest: DictionaryManifest,
  length: number,
): Promise<readonly (readonly [string, number])[]> {
  const name = `spelling-${String(length).padStart(2, '0')}.json`;
  const file = manifest.suggestions?.[name];
  if (!file) return [];
  const cached = cache.spellingBuckets.get(name);
  if (cached) {
    cache.spellingBuckets.delete(name);
    cache.spellingBuckets.set(name, cached);
    return cached;
  }
  const decoded = await readVerifiedAssetJson(assets, name, file);
  if (decoded === null) throw '本地拼写候选索引缺失，请重新准备词库';
  if (!Array.isArray(decoded) || decoded.length > 100_000 || !decoded.every(row => Array.isArray(row) && row.length === 2
    && typeof row[0] === 'string' && /^[a-z]{3,32}$/u.test(row[0]) && row[0].length === length
    && typeof row[1] === 'number' && Number.isFinite(row[1]) && row[1] > 0)) {
    throw '本地拼写候选索引格式无效';
  }
  const rows = decoded as readonly (readonly [string, number])[];
  cache.spellingBuckets.set(name, rows);
  if (cache.spellingBuckets.size > MAX_SPELLING_BUCKETS_CACHED) {
    const oldest = cache.spellingBuckets.keys().next().value;
    if (oldest !== undefined) cache.spellingBuckets.delete(oldest);
  }
  return rows;
}

/**
 * Batch-check normalized words against the local ECDICT shards.
 * Groups words by 2-hex SHA-256 shard prefix so each shard is read at most once,
 * caches only valid word-key sets in memory (dropping definitions immediately),
 * and degrades cleanly (`available: false`) when ecdict-v2 is absent.
 */
export async function checkDictionaryWords(
  assets: ImmutableDictionaryAssets,
  words: readonly string[],
): Promise<CheckDictionaryWordsResult> {
  if (!Array.isArray(words) || words.length > MAX_DICTIONARY_CHECK_WORDS) {
    throw `单次拼写检查词数不能超过 ${MAX_DICTIONARY_CHECK_WORDS}`;
  }
  const cache = getLexiconCache(assets);
  const v3 = await loadV3Engine(assets, cache);
  if (v3 !== null) {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of words) {
      if (typeof raw !== 'string') continue;
      const normalized = normalizeWordQuery(raw);
      if (!normalized || normalized.length > 100 || seen.has(normalized)) continue;
      seen.add(normalized);
      unique.push(normalized);
    }
    if (unique.length === 0) return {unknown: [], extended: [], available: true};
    const unknown: string[] = [];
    const extended: string[] = [];
    try {
      for (const word of unique) {
        const tier = v3.classifyWord(word);
        if (tier === 'unknown') unknown.push(word);
        else if (tier === 'expanded') extended.push(word);
      }
    } catch (cause) {
      throw formatV3Error(cause);
    }
    return {unknown, extended, available: true};
  }

  const manifest = await loadManifest(assets, cache);
  if (!manifest) return {unknown: [], extended: [], available: false};

  const unique: string[] = [];
  const seen = new Set<string>();
  const buckets = new Map<string, string[]>();
  for (const raw of words) {
    if (typeof raw !== 'string') continue;
    const normalized = normalizeWordQuery(raw);
    if (!normalized || normalized.length > 100 || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
    const prefix = shardPrefix(normalized);
    let list = buckets.get(prefix);
    if (!list) { list = []; buckets.set(prefix, list); }
    list.push(normalized);
  }
  if (unique.length === 0) return {unknown: [], extended: [], available: true};

  const baseKnown = new Set<string>();
  const expandedOnly = new Set<string>();
  for (const [prefix, bucketWords] of buckets) {
    const tiers = await loadShardKeySet(assets, cache, manifest, prefix);
    for (const word of bucketWords) {
      if (tiers.base.has(word)) baseKnown.add(word);
      else if (tiers.expandedOnly.has(word)) expandedOnly.add(word);
    }
  }
  const unknown = unique.filter(word => !baseKnown.has(word) && !expandedOnly.has(word));
  const extended = unique.filter(word => expandedOnly.has(word));
  return {unknown, extended, available: true};
}

/**
 * On-demand spelling & form suggestions for a single unknown word.
 * Reuses strip-word variants from the target shard plus `spelling-03..32.json`
 * ranked by Damerau-Levenshtein distance and frequency rank.
 */
export async function suggestDictionaryWord(
  assets: ImmutableDictionaryAssets,
  word: string,
  limit?: number | null,
): Promise<SuggestDictionaryWordResult> {
  const query = normalizeWordQuery(word);
  const maxResults = limit === null || limit === undefined
    ? DEFAULT_SUGGESTION_LIMIT
    : Math.max(1, Math.min(MAX_SUGGESTION_LIMIT, Math.trunc(limit)));
  if (!query || query.length > 100) {
    return {word: query, suggestions: [], available: true};
  }
  const cache = getLexiconCache(assets);
  const v3 = await loadV3Engine(assets, cache);
  if (v3 !== null) {
    const excluded = new Set<string>([query]);
    const suggestions: DictionarySuggestionWire[] = [];
    const stripped = stripWord(query);

    try {
      if (stripped.length > 0) {
        const slot = v3.readSlot(stripped);
        if (slot) {
          const formCandidates = new Set<string>();
          for (const entry of slot.entries) {
            const candidate = normalizeWordQuery(entry.word);
            if (candidate) formCandidates.add(candidate);
          }
          for (const variant of slot.variants) {
            const candidate = normalizeWordQuery(variant);
            if (candidate) formCandidates.add(candidate);
          }
          const forms = [...formCandidates]
            .filter(candidate => !excluded.has(candidate) && isLexiconQuery(candidate) && stripWord(candidate) === stripped)
            .sort((a, b) => a.localeCompare(b, 'en'));
          for (const candidate of forms.slice(0, maxResults)) {
            excluded.add(candidate);
            suggestions.push({word: candidate, kind: 'form'});
          }
        }
      }

      const spellingTarget = /^[a-z]{3,32}$/u.test(query) ? query : /^[a-z]{3,32}$/u.test(stripped) ? stripped : '';
      if (suggestions.length < maxResults && spellingTarget.length >= 3) {
        const distanceLimit = spellingTarget.length >= 7 ? 2 : 1;
        const candidates: {word: string; distance: number; rank: number}[] = [];
        const scanDistance = (maxDist: number): void => {
          for (let len = Math.max(3, spellingTarget.length - maxDist); len <= Math.min(32, spellingTarget.length + maxDist); len++) {
            for (const [candidate, rank] of v3.getRankedBucket(len)) {
              if (excluded.has(candidate)) continue;
              const distance = editDistance(spellingTarget, candidate, maxDist);
              if (distance <= maxDist) candidates.push({word: candidate, distance, rank});
            }
          }
        };
        scanDistance(distanceLimit);
        if (candidates.length === 0 && distanceLimit === 1 && spellingTarget.length >= 5) {
          scanDistance(2);
        }
        candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, 'en'));
        for (const candidate of candidates.slice(0, maxResults - suggestions.length)) {
          excluded.add(candidate.word);
          suggestions.push({word: candidate.word, kind: 'spelling'});
        }
      }
    } catch (cause) {
      throw formatV3Error(cause);
    }

    return {word: query, suggestions, available: true};
  }

  const manifest = await loadManifest(assets, cache);
  if (!manifest) return {word: query, suggestions: [], available: false};

  const excluded = new Set<string>([query]);
  const suggestions: DictionarySuggestionWire[] = [];
  const stripped = stripWord(query);

  if (stripped.length > 0) {
    const prefix = shardPrefix(stripped);
    const file = manifest.files[prefix];
    if (file) {
      const shard = await readVerifiedAssetJson(assets, `${prefix}.json`, file);
      if (isRecord(shard) && Object.hasOwn(shard, stripped)) {
        const slot = shard[stripped];
        if (isRecord(slot) && Array.isArray(slot.e)) {
          const formCandidates = new Set<string>();
          for (const entry of slot.e) {
            if (Array.isArray(entry) && typeof entry[0] === 'string') {
              const candidate = normalizeWordQuery(entry[0]);
              if (candidate) formCandidates.add(candidate);
            }
          }
          if (Array.isArray(slot.s)) {
            for (const variant of slot.s) {
              if (typeof variant === 'string') {
                const candidate = normalizeWordQuery(variant);
                if (candidate) formCandidates.add(candidate);
              }
            }
          }
          const forms = [...formCandidates]
            .filter(candidate => !excluded.has(candidate) && isLexiconQuery(candidate) && stripWord(candidate) === stripped)
            .sort((a, b) => a.localeCompare(b, 'en'));
          for (const candidate of forms.slice(0, maxResults)) {
            excluded.add(candidate);
            suggestions.push({word: candidate, kind: 'form'});
          }
        }
      }
    }
  }

  const spellingTarget = /^[a-z]{3,32}$/u.test(query) ? query : /^[a-z]{3,32}$/u.test(stripped) ? stripped : '';
  if (suggestions.length < maxResults && spellingTarget.length >= 3) {
    const distanceLimit = spellingTarget.length >= 7 ? 2 : 1;
    const candidates: {word: string; distance: number; rank: number}[] = [];
    const scanDistance = async (maxDist: number): Promise<void> => {
      for (let len = Math.max(3, spellingTarget.length - maxDist); len <= Math.min(32, spellingTarget.length + maxDist); len++) {
        for (const [candidate, rank] of await loadSpellingBucket(assets, cache, manifest, len)) {
          if (excluded.has(candidate)) continue;
          const distance = editDistance(spellingTarget, candidate, maxDist);
          if (distance <= maxDist) candidates.push({word: candidate, distance, rank});
        }
      }
    };
    await scanDistance(distanceLimit);
    if (candidates.length === 0 && distanceLimit === 1 && spellingTarget.length >= 5) {
      await scanDistance(2);
    }
    candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, 'en'));
    for (const candidate of candidates.slice(0, maxResults - suggestions.length)) {
      excluded.add(candidate.word);
      suggestions.push({word: candidate.word, kind: 'spelling'});
    }
  }

  return {word: query, suggestions, available: true};
}

interface DecodedSlot {
  readonly entries: readonly DictionaryEntryWire[];
  readonly lemmas: readonly string[];
  readonly variants: readonly string[];
}

function decodeV2Slot(value: unknown): DecodedSlot {
  if (!isRecord(value) || !Array.isArray(value.e) || !Array.isArray(value.l)
    || value.l.length > 32 || !value.l.every(word => typeof word === 'string' && word.length <= 200)) {
    throw '本地词条数据损坏。';
  }
  if (value.s !== undefined && (!Array.isArray(value.s) || value.s.length > 32 || !value.s.every(word => typeof word === 'string' && word.length <= 100))) {
    throw '本地形式匹配索引损坏。';
  }
  const entries = value.e.map((entry: unknown): DictionaryEntryWire => {
    if (!Array.isArray(entry) || entry.length !== 5 || !entry.every(field => typeof field === 'string')) {
      throw '本地词条数据损坏。';
    }
    return {
      word: entry[0] as string,
      phonetic: entry[1] as string,
      translation: entry[2] as string,
      definition: entry[3] as string,
      exchange: entry[4] as string,
    };
  });
  return {entries, lemmas: value.l as string[], variants: (value.s ?? []) as string[]};
}

async function readV2Slot(
  assets: ImmutableDictionaryAssets,
  manifest: DictionaryManifest,
  word: string,
): Promise<DecodedSlot | undefined> {
  const prefix = shardPrefix(word);
  const file = manifest.files[prefix];
  if (!file) return undefined;
  const shard = await readVerifiedAssetJson(assets, `${prefix}.json`, file);
  if (shard === null) throw '本地词库资源缺失，请重新准备词库';
  if (!isRecord(shard)) throw '本地词库格式无效';
  return Object.hasOwn(shard, word) ? decodeV2Slot(shard[word]) : undefined;
}

/**
 * Core-side offline dictionary word lookup.
 * Prefers ecdict-v3 readonly SQLite when installed, falling back seamlessly to ecdict-v2.
 */
export async function lookupDictionaryWord(
  assets: ImmutableDictionaryAssets,
  word: string,
): Promise<LookupDictionaryWordResult> {
  const query = normalizeLookupQuery(word);
  if (!isLexiconQuery(query)) {
    throw '请选择一个英文单词或短语。';
  }
  const cache = getLexiconCache(assets);
  const v3 = await loadV3Engine(assets, cache);
  if (v3 !== null) {
    try {
      const match = v3.readSlot(query);
      const entries: DictionaryEntryWire[] = [...(match?.entries ?? [])];
      for (const lemma of match?.lemmas ?? []) {
        if (lemma === query) continue;
        const base = v3.readSlot(lemma);
        for (const entry of base?.entries ?? []) {
          if (!entries.some(item => item.word === entry.word && item.translation === entry.translation && item.definition === entry.definition)) {
            entries.push(entry);
          }
        }
      }

      const maximum = entries.length > 0 ? 3 : 8;
      const excluded = new Set<string>([query, ...entries.map(entry => normalizeLookupQuery(entry.word))]);
      const stripped = stripWord(query);
      const formSlot = stripped === query ? match : (stripped.length > 0 ? v3.readSlot(stripped) : undefined);
      const forms = [...new Set([
        ...(formSlot?.entries.map(entry => normalizeLookupQuery(entry.word)) ?? []),
        ...(formSlot?.variants ?? []),
      ])]
        .filter(candidate => !excluded.has(candidate) && isLexiconQuery(candidate) && stripWord(candidate) === stripped)
        .sort();
      const suggestions: DictionarySuggestionWire[] = forms.slice(0, maximum).map(candidate => ({word: candidate, kind: 'form'}));

      const spellingTarget = /^[a-z]{3,32}$/u.test(query) ? query : '';
      if (suggestions.length < maximum && spellingTarget.length >= 3) {
        const distanceLimit = spellingTarget.length >= 7 ? 2 : 1;
        const candidates: {word: string; distance: number; rank: number}[] = [];
        for (let len = Math.max(3, spellingTarget.length - distanceLimit); len <= Math.min(32, spellingTarget.length + distanceLimit); len++) {
          for (const [candidate, rank] of v3.getRankedBucket(len)) {
            if (excluded.has(candidate) || forms.includes(candidate)) continue;
            const distance = editDistance(spellingTarget, candidate, distanceLimit);
            if (distance <= distanceLimit) candidates.push({word: candidate, distance, rank});
          }
        }
        candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, 'en'));
        for (const candidate of candidates.slice(0, maximum - suggestions.length)) {
          suggestions.push({word: candidate.word, kind: 'spelling'});
        }
      }

      return {query, entries, suggestions};
    } catch (cause) {
      throw formatV3Error(cause);
    }
  }

  const manifest = await loadManifest(assets, cache);
  if (!manifest) {
    throw '本地词库资源缺失，请重新准备词库';
  }

  const match = await readV2Slot(assets, manifest, query);
  const entries: DictionaryEntryWire[] = [...(match?.entries ?? [])];
  for (const lemma of match?.lemmas ?? []) {
    if (lemma === query) continue;
    const base = await readV2Slot(assets, manifest, lemma);
    for (const entry of base?.entries ?? []) {
      if (!entries.some(item => item.word === entry.word && item.translation === entry.translation && item.definition === entry.definition)) {
        entries.push(entry);
      }
    }
  }

  const maximum = entries.length > 0 ? 3 : 8;
  const excluded = new Set<string>([query, ...entries.map(entry => normalizeLookupQuery(entry.word))]);
  const stripped = stripWord(query);
  const formSlot = stripped === query ? match : (stripped.length > 0 ? await readV2Slot(assets, manifest, stripped) : undefined);
  const forms = [...new Set([
    ...(formSlot?.entries.map(entry => normalizeLookupQuery(entry.word)) ?? []),
    ...(formSlot?.variants ?? []),
  ])]
    .filter(candidate => !excluded.has(candidate) && isLexiconQuery(candidate) && stripWord(candidate) === stripped)
    .sort();
  const suggestions: DictionarySuggestionWire[] = forms.slice(0, maximum).map(candidate => ({word: candidate, kind: 'form'}));

  const spellingTarget = /^[a-z]{3,32}$/u.test(query) ? query : '';
  if (suggestions.length < maximum && spellingTarget.length >= 3) {
    const distanceLimit = spellingTarget.length >= 7 ? 2 : 1;
    const candidates: {word: string; distance: number; rank: number}[] = [];
    for (let len = Math.max(3, spellingTarget.length - distanceLimit); len <= Math.min(32, spellingTarget.length + distanceLimit); len++) {
      for (const [candidate, rank] of await loadSpellingBucket(assets, cache, manifest, len)) {
        if (excluded.has(candidate) || forms.includes(candidate)) continue;
        const distance = editDistance(spellingTarget, candidate, distanceLimit);
        if (distance <= distanceLimit) candidates.push({word: candidate, distance, rank});
      }
    }
    candidates.sort((a, b) => a.distance - b.distance || a.rank - b.rank || a.word.localeCompare(b.word, 'en'));
    for (const candidate of candidates.slice(0, maximum - suggestions.length)) {
      suggestions.push({word: candidate.word, kind: 'spelling'});
    }
  }

  return {query, entries, suggestions};
}
