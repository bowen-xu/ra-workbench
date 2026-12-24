import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync, type StatementSync} from 'node:sqlite';
import {gunzipSync, inflateRawSync} from 'node:zlib';

export const SPELL_LEXICON_MAGIC = 'RASPLV03';
export const SPELL_LEXICON_FORMAT_VERSION = 3;
export const SPELL_LEXICON_HEADER_BYTES = 40;
export const MIN_SPELL_BLOCK_SIZE = 1;
export const MAX_SPELL_BLOCK_SIZE = 4096;
export const MIN_RANKED_WORD_LENGTH = 3;
export const MAX_RANKED_WORD_LENGTH = 32;
export const MAX_ASCII_WORD_LENGTH = 255;

const MAX_V3_MANIFEST_BYTES = 100_000;
const MAX_V3_SPELL_GZIP_BYTES = 32 * 1024 * 1024;
const MAX_V3_SQLITE_BYTES = 1024 * 1024 * 1024;
const MAX_V3_LICENSE_BYTES = 256 * 1024;
const MAX_BLOCK_CACHE_ENTRIES = 16;
const MAX_RANKED_BUCKETS_CACHED = 16;

const MAGIC_BYTES = Uint8Array.from(SPELL_LEXICON_MAGIC, ch => ch.charCodeAt(0));

const IRREGULAR_CONTRACTION_STEMS: Readonly<Record<string, string>> = {
  "won't": 'will',
  "can't": 'can',
  "shan't": 'shall',
  "ain't": 'be',
};

const CONTRACTION_PATTERN = /^([a-z]+)(?:n't|'re|'ve|'ll|'d|'m|'s)$/u;

export type RankedWordEntry = readonly [word: string, rank: number];
export type SpellWordTier = 'base' | 'expanded' | 'unknown';
export type RawEntryTuple = readonly [
  word: string,
  phonetic: string,
  translation: string,
  definition: string,
  exchange: string,
];
export type DefinitionBlockSlot = readonly [
  word: string,
  entries: readonly RawEntryTuple[],
  lemmas: readonly string[],
  variants: readonly string[],
];

export interface DictionaryV3ManifestFile {
  readonly bytes: number;
  readonly sha256: string;
}

export interface DictionaryV3Manifest {
  readonly format: 3;
  readonly version: 'ecdict-v3';
  readonly schema: 'hybrid-sqlite-frontcoding-v3';
  readonly source: string;
  readonly ref: string;
  readonly corpus: string;
  readonly entryCount: number;
  readonly wordCount: number;
  readonly spell: {
    readonly magic: 'RASPLV03';
    readonly blockSize: number;
    readonly baseWordCount: number;
    readonly expandedWordCount: number;
    readonly spellingWordCount: number;
    readonly rankingPolicy: string;
  };
  readonly definitions: {
    readonly schemaVersion: 3;
    readonly blockSize: number;
    readonly blockCount: number;
    readonly contentSha256: string;
  };
  readonly files: {
    readonly 'spell-lexicon.bin.gz': DictionaryV3ManifestFile;
    readonly 'definitions.sqlite3': DictionaryV3ManifestFile;
    readonly 'LICENSE.txt': DictionaryV3ManifestFile;
  };
}

export interface DecodedRankedBucketMeta {
  readonly wordLength: number;
  readonly wordCount: number;
  readonly offset: number;
  readonly byteLength: number;
}

export interface ExpandedLexiconIndex {
  readonly blockSize: number;
  readonly expandedWordCount: number;
  readonly expandedBlockCount: number;
  readonly expandedData: Uint8Array;
  readonly expandedBlockOffsets: Uint32Array;
}

export interface DecodedSpellLexicon extends ExpandedLexiconIndex {
  readonly formatVersion: 3;
  readonly baseWords: ReadonlySet<string>;
  readonly rankedData: Uint8Array;
  readonly rankedBuckets: ReadonlyMap<number, DecodedRankedBucketMeta>;
  hasBaseWord(word: string): boolean;
  hasExpandedWord(word: string): boolean;
  classifyWord(word: string): SpellWordTier;
  decodeRankedBucket(wordLength: number): readonly RankedWordEntry[];
}

export interface DictionaryV3Entry {
  readonly word: string;
  readonly phonetic: string;
  readonly translation: string;
  readonly definition: string;
  readonly exchange: string;
}

export interface DictionaryV3Slot {
  readonly entries: readonly DictionaryV3Entry[];
  readonly lemmas: readonly string[];
  readonly variants: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertValidAsciiByte(byte: number, context: string): void {
  if (byte < 0x20 || byte > 0x7e) {
    throw new Error(`DICTIONARY_V3_INVALID_ASCII: ${context}`);
  }
}

function decodeAsciiString(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function decodeVarint(bytes: Uint8Array, offset: number, end: number): readonly [value: number, nextOffset: number] {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < end) {
    const byte = bytes[pos++]!;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      if (result <= 0) throw new Error('DICTIONARY_V3_INVALID_RANK_VALUE');
      return [result >>> 0, pos] as const;
    }
    shift += 7;
    if (shift >= 35) throw new Error('DICTIONARY_V3_VARINT_OVERFLOW');
  }
  throw new Error('DICTIONARY_V3_TRUNCATED_VARINT');
}

function decodeManifestFile(entry: unknown, maxBytes: number): DictionaryV3ManifestFile {
  if (
    !isRecord(entry)
    || typeof entry.bytes !== 'number'
    || !Number.isSafeInteger(entry.bytes)
    || entry.bytes < 1
    || entry.bytes > maxBytes
    || typeof entry.sha256 !== 'string'
    || !/^[0-9a-f]{64}$/u.test(entry.sha256)
  ) {
    throw new Error('DICTIONARY_V3_MANIFEST_FILE_INVALID');
  }
  return {bytes: entry.bytes, sha256: entry.sha256};
}

export function decodeDictionaryV3Manifest(value: unknown): DictionaryV3Manifest {
  if (
    !isRecord(value)
    || value.format !== 3
    || value.version !== 'ecdict-v3'
    || value.schema !== 'hybrid-sqlite-frontcoding-v3'
    || typeof value.source !== 'string' || value.source.trim().length === 0
    || typeof value.ref !== 'string' || !/^[A-Za-z0-9._-]{4,64}$/u.test(value.ref)
    || typeof value.corpus !== 'string' || value.corpus.trim().length === 0
    || typeof value.entryCount !== 'number' || !Number.isSafeInteger(value.entryCount) || value.entryCount < 1
    || typeof value.wordCount !== 'number' || !Number.isSafeInteger(value.wordCount) || value.wordCount < 1
    || !isRecord(value.spell)
    || !isRecord(value.definitions)
    || !isRecord(value.files)
  ) {
    throw new Error('DICTIONARY_V3_MANIFEST_INVALID');
  }

  const {spell, definitions, files} = value;
  if (
    spell.magic !== SPELL_LEXICON_MAGIC
    || typeof spell.blockSize !== 'number' || !Number.isInteger(spell.blockSize)
    || spell.blockSize < MIN_SPELL_BLOCK_SIZE || spell.blockSize > MAX_SPELL_BLOCK_SIZE
    || typeof spell.baseWordCount !== 'number' || !Number.isSafeInteger(spell.baseWordCount) || spell.baseWordCount < 0
    || typeof spell.expandedWordCount !== 'number' || !Number.isSafeInteger(spell.expandedWordCount) || spell.expandedWordCount < 0
    || typeof spell.spellingWordCount !== 'number' || !Number.isSafeInteger(spell.spellingWordCount) || spell.spellingWordCount < 0
    || typeof spell.rankingPolicy !== 'string' || spell.rankingPolicy.trim().length === 0
  ) {
    throw new Error('DICTIONARY_V3_MANIFEST_SPELL_INVALID');
  }

  if (
    definitions.schemaVersion !== 3
    || typeof definitions.blockSize !== 'number' || !Number.isInteger(definitions.blockSize) || definitions.blockSize < 1 || definitions.blockSize > 4096
    || typeof definitions.blockCount !== 'number' || !Number.isSafeInteger(definitions.blockCount) || definitions.blockCount < 1
    || typeof definitions.contentSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(definitions.contentSha256)
  ) {
    throw new Error('DICTIONARY_V3_MANIFEST_DEFINITIONS_INVALID');
  }

  return {
    format: 3,
    version: 'ecdict-v3',
    schema: 'hybrid-sqlite-frontcoding-v3',
    source: value.source,
    ref: value.ref,
    corpus: value.corpus,
    entryCount: value.entryCount,
    wordCount: value.wordCount,
    spell: {
      magic: SPELL_LEXICON_MAGIC,
      blockSize: spell.blockSize,
      baseWordCount: spell.baseWordCount,
      expandedWordCount: spell.expandedWordCount,
      spellingWordCount: spell.spellingWordCount,
      rankingPolicy: spell.rankingPolicy,
    },
    definitions: {
      schemaVersion: 3,
      blockSize: definitions.blockSize,
      blockCount: definitions.blockCount,
      contentSha256: definitions.contentSha256,
    },
    files: {
      'spell-lexicon.bin.gz': decodeManifestFile(files['spell-lexicon.bin.gz'], MAX_V3_SPELL_GZIP_BYTES),
      'definitions.sqlite3': decodeManifestFile(files['definitions.sqlite3'], MAX_V3_SQLITE_BYTES),
      'LICENSE.txt': decodeManifestFile(files['LICENSE.txt'], MAX_V3_LICENSE_BYTES),
    },
  };
}

/**
 * Exact O(log N) binary-search + zero-allocation in-block Front-Coding lookup.
 * Rejects non-ASCII queries immediately.
 */
export function hasExpandedWord(index: ExpandedLexiconIndex, word: string): boolean {
  const wordLen = word.length;
  if (wordLen === 0 || wordLen > MAX_ASCII_WORD_LENGTH || index.expandedWordCount === 0 || index.expandedBlockCount === 0) {
    return false;
  }
  for (let i = 0; i < wordLen; i += 1) {
    const code = word.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }

  const {expandedData: data, expandedBlockOffsets: offsets, expandedBlockCount: blockCount, blockSize} = index;

  let lo = 0;
  let hi = blockCount - 1;
  let targetBlock = -1;
  let targetMatchedPrefix = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const blockStart = offsets[mid]!;
    const firstLen = data[blockStart]!;
    const firstBytesStart = blockStart + 1;
    const minLen = Math.min(firstLen, wordLen);
    let k = 0;
    while (k < minLen && data[firstBytesStart + k] === word.charCodeAt(k)) k += 1;

    if (k === firstLen && k === wordLen) {
      return true;
    }
    const firstLessThanWord = k === firstLen || (k < wordLen && data[firstBytesStart + k]! < word.charCodeAt(k));
    if (firstLessThanWord) {
      targetBlock = mid;
      targetMatchedPrefix = k;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (targetBlock < 0) return false;

  const blockWordCount = targetBlock === blockCount - 1
    ? index.expandedWordCount - targetBlock * blockSize
    : blockSize;

  const blockStart = offsets[targetBlock]!;
  const firstLen = data[blockStart]!;
  let pos = blockStart + 1 + firstLen;
  let matchedPrefixLen = targetMatchedPrefix;

  for (let i = 1; i < blockWordCount; i += 1) {
    const commonPrefix = data[pos++]!;
    const suffixLen = data[pos++]!;
    const suffixStart = pos;
    pos += suffixLen;

    if (commonPrefix < matchedPrefixLen) return false;
    if (commonPrefix > matchedPrefixLen) continue;

    const remainingWord = wordLen - matchedPrefixLen;
    const minRem = Math.min(suffixLen, remainingWord);
    let k = 0;
    while (k < minRem && data[suffixStart + k] === word.charCodeAt(matchedPrefixLen + k)) k += 1;
    matchedPrefixLen += k;

    if (k === suffixLen && matchedPrefixLen === wordLen) return true;
    if (k < suffixLen && (matchedPrefixLen === wordLen || data[suffixStart + k]! > word.charCodeAt(matchedPrefixLen))) {
      return false;
    }
  }

  return false;
}

export function decodeRankedBucket(
  lexicon: Pick<DecodedSpellLexicon, 'rankedData' | 'rankedBuckets'>,
  wordLength: number,
): readonly RankedWordEntry[] {
  const meta = lexicon.rankedBuckets.get(wordLength);
  if (!meta) return [];
  const data = lexicon.rankedData;
  const end = meta.offset + meta.byteLength;
  let pos = meta.offset;
  const rows: RankedWordEntry[] = new Array(meta.wordCount);
  const scratch = new Uint8Array(wordLength);

  for (let i = 0; i < meta.wordCount; i += 1) {
    if (pos >= end) throw new Error('DICTIONARY_V3_TRUNCATED_RANKED_BUCKET');
    const prefixLen = data[pos++]!;
    if ((i === 0 && prefixLen !== 0) || (i > 0 && prefixLen >= wordLength)) {
      throw new Error('DICTIONARY_V3_CORRUPT_RANKED_PREFIX');
    }
    const suffixLen = wordLength - prefixLen;
    if (pos + suffixLen > end) throw new Error('DICTIONARY_V3_TRUNCATED_RANKED_SUFFIX');
    for (let j = 0; j < suffixLen; j += 1) {
      const byte = data[pos++]!;
      if (byte < 0x61 || byte > 0x7a) throw new Error('DICTIONARY_V3_CORRUPT_RANKED_CHAR');
      scratch[prefixLen + j] = byte;
    }
    const [rank, nextPos] = decodeVarint(data, pos, end);
    pos = nextPos;
    rows[i] = [decodeAsciiString(scratch, 0, wordLength), rank] as const;
  }

  if (pos !== end) throw new Error('DICTIONARY_V3_TRAILING_RANKED_BYTES');
  return rows;
}

export function decodeSpellLexicon(bytes: Uint8Array): DecodedSpellLexicon {
  if (bytes.byteLength < SPELL_LEXICON_HEADER_BYTES) {
    throw new Error('DICTIONARY_V3_TRUNCATED_HEADER');
  }
  for (let i = 0; i < MAGIC_BYTES.length; i += 1) {
    if (bytes[i] !== MAGIC_BYTES[i]) {
      throw new Error('DICTIONARY_V3_INVALID_MAGIC');
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formatVersion = view.getUint32(8, true);
  if (formatVersion !== SPELL_LEXICON_FORMAT_VERSION) {
    throw new Error(`DICTIONARY_V3_UNSUPPORTED_VERSION: ${formatVersion}`);
  }
  const blockSize = view.getUint32(12, true);
  if (blockSize < MIN_SPELL_BLOCK_SIZE || blockSize > MAX_SPELL_BLOCK_SIZE) {
    throw new Error(`DICTIONARY_V3_INVALID_BLOCK_SIZE: ${blockSize}`);
  }

  const baseWordCount = view.getUint32(16, true);
  const baseSectionByteLength = view.getUint32(20, true);
  const expandedWordCount = view.getUint32(24, true);
  const expandedBlockCount = view.getUint32(28, true);
  const expandedDataByteLength = view.getUint32(32, true);
  const rankedBucketCount = view.getUint32(36, true);

  const expectedExpandedBlocks = expandedWordCount === 0 ? 0 : Math.ceil(expandedWordCount / blockSize);
  if (expandedBlockCount !== expectedExpandedBlocks) {
    throw new Error('DICTIONARY_V3_CORRUPT_BLOCK_COUNT');
  }

  const baseStart = SPELL_LEXICON_HEADER_BYTES;
  const expandedStart = baseStart + baseSectionByteLength;
  const rankedStart = expandedStart + expandedDataByteLength;
  if (rankedStart > bytes.byteLength) {
    throw new Error('DICTIONARY_V3_TRUNCATED_SECTIONS');
  }

  const baseWords = new Set<string>();
  const baseScratch = new Uint8Array(MAX_ASCII_WORD_LENGTH);
  let pos = baseStart;
  let prevLen = 0;
  for (let i = 0; i < baseWordCount; i += 1) {
    if (pos + 2 > expandedStart) throw new Error('DICTIONARY_V3_TRUNCATED_BASE_ENTRY');
    const prefixLen = bytes[pos++]!;
    const suffixLen = bytes[pos++]!;
    if ((i === 0 && prefixLen !== 0) || prefixLen > prevLen || suffixLen === 0 || prefixLen + suffixLen > MAX_ASCII_WORD_LENGTH) {
      throw new Error('DICTIONARY_V3_CORRUPT_BASE_ENTRY');
    }
    if (pos + suffixLen > expandedStart) throw new Error('DICTIONARY_V3_TRUNCATED_BASE_SUFFIX');
    for (let j = 0; j < suffixLen; j += 1) {
      const byte = bytes[pos++]!;
      assertValidAsciiByte(byte, 'baseWords');
      baseScratch[prefixLen + j] = byte;
    }
    prevLen = prefixLen + suffixLen;
    baseWords.add(decodeAsciiString(baseScratch, 0, prevLen));
  }
  if (pos !== expandedStart) {
    throw new Error('DICTIONARY_V3_TRAILING_BASE_BYTES');
  }

  const expandedData = bytes.slice(expandedStart, rankedStart);
  const expandedBlockOffsets = new Uint32Array(expandedBlockCount);
  let expPos = 0;
  for (let b = 0; b < expandedBlockCount; b += 1) {
    if (expPos >= expandedDataByteLength) throw new Error('DICTIONARY_V3_TRUNCATED_EXPANDED_BLOCK');
    expandedBlockOffsets[b] = expPos;
    const firstLen = expandedData[expPos++]!;
    if (firstLen === 0 || expPos + firstLen > expandedDataByteLength) {
      throw new Error('DICTIONARY_V3_CORRUPT_EXPANDED_FIRST_WORD');
    }
    for (let j = 0; j < firstLen; j += 1) {
      assertValidAsciiByte(expandedData[expPos++]!, 'expandedWords.first');
    }
    let blockPrevLen = firstLen;
    const countInBlock = b === expandedBlockCount - 1
      ? expandedWordCount - b * blockSize
      : blockSize;
    for (let i = 1; i < countInBlock; i += 1) {
      if (expPos + 2 > expandedDataByteLength) throw new Error('DICTIONARY_V3_TRUNCATED_EXPANDED_ENTRY');
      const prefixLen = expandedData[expPos++]!;
      const suffixLen = expandedData[expPos++]!;
      if (prefixLen > blockPrevLen || suffixLen === 0 || prefixLen + suffixLen > MAX_ASCII_WORD_LENGTH) {
        throw new Error('DICTIONARY_V3_CORRUPT_EXPANDED_ENTRY');
      }
      if (expPos + suffixLen > expandedDataByteLength) throw new Error('DICTIONARY_V3_TRUNCATED_EXPANDED_SUFFIX');
      for (let j = 0; j < suffixLen; j += 1) {
        assertValidAsciiByte(expandedData[expPos++]!, 'expandedWords.suffix');
      }
      blockPrevLen = prefixLen + suffixLen;
    }
  }
  if (expPos !== expandedDataByteLength) {
    throw new Error('DICTIONARY_V3_TRAILING_EXPANDED_BYTES');
  }

  const rankedData = bytes.slice(rankedStart);
  const rankedView = new DataView(rankedData.buffer, rankedData.byteOffset, rankedData.byteLength);
  const rankedBuckets = new Map<number, DecodedRankedBucketMeta>();
  let rPos = 0;
  for (let i = 0; i < rankedBucketCount; i += 1) {
    if (rPos + 9 > rankedData.byteLength) throw new Error('DICTIONARY_V3_TRUNCATED_RANKED_HEADER');
    const wordLength = rankedData[rPos++]!;
    const wordCount = rankedView.getUint32(rPos, true);
    rPos += 4;
    const byteLength = rankedView.getUint32(rPos, true);
    rPos += 4;
    if (wordLength < MIN_RANKED_WORD_LENGTH || wordLength > MAX_RANKED_WORD_LENGTH || wordCount === 0 || rankedBuckets.has(wordLength)) {
      throw new Error('DICTIONARY_V3_CORRUPT_RANKED_HEADER');
    }
    if (rPos + byteLength > rankedData.byteLength) {
      throw new Error('DICTIONARY_V3_TRUNCATED_RANKED_PAYLOAD');
    }
    rankedBuckets.set(wordLength, {wordLength, wordCount, offset: rPos, byteLength});
    rPos += byteLength;
  }
  if (rPos !== rankedData.byteLength) {
    throw new Error('DICTIONARY_V3_TRAILING_FILE_BYTES');
  }

  const lexicon: DecodedSpellLexicon = {
    formatVersion: 3,
    blockSize,
    baseWords,
    expandedWordCount,
    expandedBlockCount,
    expandedData,
    expandedBlockOffsets,
    rankedData,
    rankedBuckets,
    hasBaseWord(word: string): boolean {
      return baseWords.has(word);
    },
    hasExpandedWord(word: string): boolean {
      return hasExpandedWord(lexicon, word);
    },
    classifyWord(word: string): SpellWordTier {
      if (baseWords.has(word)) return 'base';
      if (hasExpandedWord(lexicon, word)) {
        const irregularStem = IRREGULAR_CONTRACTION_STEMS[word];
        if (irregularStem !== undefined && baseWords.has(irregularStem)) return 'base';
        const match = CONTRACTION_PATTERN.exec(word);
        if (match && baseWords.has(match[1]!)) return 'base';
        return 'expanded';
      }
      return 'unknown';
    },
    decodeRankedBucket(wordLength: number): readonly RankedWordEntry[] {
      return decodeRankedBucket(lexicon, wordLength);
    },
  };

  return lexicon;
}

export function parseDefinitionBlockJson(jsonText: string): readonly DefinitionBlockSlot[] {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) throw new Error('DICTIONARY_V3_BLOCK_NOT_ARRAY');
  for (const slot of parsed) {
    if (!Array.isArray(slot) || slot.length !== 4) {
      throw new Error('DICTIONARY_V3_SLOT_TUPLE_INVALID');
    }
    const [word, entries, lemmas, variants] = slot as [unknown, unknown, unknown, unknown];
    if (typeof word !== 'string' || word.length === 0 || !Array.isArray(entries) || !Array.isArray(lemmas) || !Array.isArray(variants)) {
      throw new Error('DICTIONARY_V3_SLOT_FIELD_INVALID');
    }
    if (lemmas.length > 32 || !lemmas.every(item => typeof item === 'string' && item.length <= 200)) {
      throw new Error('DICTIONARY_V3_SLOT_LEMMAS_INVALID');
    }
    if (variants.length > 32 || !variants.every(item => typeof item === 'string' && item.length <= 100)) {
      throw new Error('DICTIONARY_V3_SLOT_VARIANTS_INVALID');
    }
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 5 || !entry.every(field => typeof field === 'string')) {
        throw new Error('DICTIONARY_V3_SLOT_ENTRY_INVALID');
      }
    }
  }
  return parsed as readonly DefinitionBlockSlot[];
}

function openReadonlySqlite(sqlitePath: string): DatabaseSync {
  const db = new DatabaseSync(sqlitePath, {readOnly: true});
  try {
    db.exec('PRAGMA query_only = ON;');
    db.exec('PRAGMA cache_size = -4096;');
    return db;
  } catch (cause) {
    try {db.close();} catch { /* ignore cleanup failure */ }
    throw cause;
  }
}

/**
 * Lightweight verification of a staged `definitions.sqlite3` file before atomic swap:
 * verifies readonly open, required tables, and `meta` table schema/integrity entries.
 */
export function verifyDictionaryV3SqliteMeta(
  sqlitePath: string,
  expected?: {
    readonly schemaVersion?: number;
    readonly blockSize?: number;
    readonly blockCount?: number;
    readonly contentSha256?: string;
  },
): ReadonlyMap<string, string> {
  const db = openReadonlySqlite(sqlitePath);
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'entry_blocks', 'block_index')",
    ).all() as ReadonlyArray<{readonly name?: unknown}>;
    const tableNames = new Set(tables.map(row => row.name));
    if (!tableNames.has('meta') || !tableNames.has('entry_blocks') || !tableNames.has('block_index')) {
      throw new Error('DICTIONARY_V3_SQLITE_TABLES_MISSING');
    }
    const rows = db.prepare('SELECT key, value FROM meta').all() as ReadonlyArray<{readonly key?: unknown; readonly value?: unknown}>;
    const meta = new Map<string, string>();
    for (const row of rows) {
      if (typeof row.key === 'string' && typeof row.value === 'string') {
        meta.set(row.key, row.value);
      }
    }
    const expectedSchema = String(expected?.schemaVersion ?? 3);
    if (meta.get('schema_version') !== expectedSchema) {
      throw new Error(`DICTIONARY_V3_SQLITE_SCHEMA_MISMATCH: ${meta.get('schema_version') ?? 'missing'}`);
    }
    if (expected?.blockSize !== undefined && meta.get('block_size') !== String(expected.blockSize)) {
      throw new Error('DICTIONARY_V3_SQLITE_BLOCK_SIZE_MISMATCH');
    }
    if (expected?.blockCount !== undefined && meta.get('block_count') !== String(expected.blockCount)) {
      throw new Error('DICTIONARY_V3_SQLITE_BLOCK_COUNT_MISMATCH');
    }
    if (expected?.contentSha256 !== undefined && meta.get('content_sha256') !== expected.contentSha256) {
      throw new Error('DICTIONARY_V3_SQLITE_CONTENT_SHA256_MISMATCH');
    }
    return meta;
  } finally {
    db.close();
  }
}

function assertSafeChildFile(directory: string, filename: string): string {
  const dirInfo = lstatSync(directory);
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new Error('DICTIONARY_V3_DIRECTORY_INVALID');
  }
  const target = path.join(directory, filename);
  const fileInfo = lstatSync(target);
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
    throw new Error(`DICTIONARY_V3_FILE_INVALID: ${filename}`);
  }
  const resolvedRoot = realpathSync(directory);
  const resolvedTarget = realpathSync(target);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`DICTIONARY_V3_PATH_ESCAPE: ${filename}`);
  }
  return resolvedTarget;
}

/**
 * Hybrid `ecdict-v3` runtime engine:
 * - Pure in-memory Front-Coding spell engine (`baseWords` Set + `expandedWords` Uint8Array + lazy ranked buckets)
 * - Lazy readonly SQLite (`query_only=ON`, `cache_size=-4096`) with 16-block deflate LRU for word definitions
 * - Synchronous `close()` to cleanly release the SQLite FD before deletion or atomic upgrade swap
 */
export class DictionaryV3Engine {
  readonly directory: string;
  readonly manifest: DictionaryV3Manifest;
  readonly sqlitePath: string;
  readonly lexicon: DecodedSpellLexicon;

  private db: DatabaseSync | null = null;
  private blockIndexStmt: StatementSync | null = null;
  private entryBlockStmt: StatementSync | null = null;
  private readonly blockCache = new Map<number, readonly DefinitionBlockSlot[]>();
  private readonly rankedBucketCache = new Map<number, readonly RankedWordEntry[]>();
  private closed = false;

  private constructor(
    directory: string,
    manifest: DictionaryV3Manifest,
    sqlitePath: string,
    lexicon: DecodedSpellLexicon,
  ) {
    this.directory = directory;
    this.manifest = manifest;
    this.sqlitePath = sqlitePath;
    this.lexicon = lexicon;
  }

  static open(directory: string): DictionaryV3Engine {
    const manifestPath = assertSafeChildFile(directory, 'manifest.json');
    const manifestRaw = readFileSync(manifestPath);
    if (manifestRaw.byteLength > MAX_V3_MANIFEST_BYTES) {
      throw new Error('DICTIONARY_V3_MANIFEST_TOO_LARGE');
    }
    let parsedManifest: unknown;
    try {
      parsedManifest = JSON.parse(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(manifestRaw));
    } catch (cause) {
      throw new Error('DICTIONARY_V3_MANIFEST_JSON_CORRUPT', {cause});
    }
    const manifest = decodeDictionaryV3Manifest(parsedManifest);

    const spellPath = assertSafeChildFile(directory, 'spell-lexicon.bin.gz');
    const spellGzip = readFileSync(spellPath);
    const expectedSpell = manifest.files['spell-lexicon.bin.gz'];
    if (spellGzip.byteLength !== expectedSpell.bytes || sha256Hex(spellGzip) !== expectedSpell.sha256) {
      throw new Error('DICTIONARY_V3_SPELL_CHECKSUM_MISMATCH');
    }
    const spellBytes = gunzipSync(spellGzip);
    const lexicon = decodeSpellLexicon(spellBytes);

    const sqlitePath = assertSafeChildFile(directory, 'definitions.sqlite3');
    return new DictionaryV3Engine(directory, manifest, sqlitePath, lexicon);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get isSqliteOpen(): boolean {
    return this.db !== null;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('DICTIONARY_V3_ENGINE_CLOSED');
    }
  }

  private ensureSqliteOpen(): {readonly blockIndexStmt: StatementSync; readonly entryBlockStmt: StatementSync} {
    this.assertOpen();
    if (this.db === null || this.blockIndexStmt === null || this.entryBlockStmt === null) {
      const db = openReadonlySqlite(this.sqlitePath);
      try {
        const blockIndexStmt = db.prepare('SELECT block_id FROM block_index WHERE first_word <= ? ORDER BY first_word DESC LIMIT 1');
        const entryBlockStmt = db.prepare('SELECT payload_deflate FROM entry_blocks WHERE block_id = ?');
        this.db = db;
        this.blockIndexStmt = blockIndexStmt;
        this.entryBlockStmt = entryBlockStmt;
      } catch (cause) {
        try {db.close();} catch { /* ignore cleanup */ }
        throw cause;
      }
    }
    return {blockIndexStmt: this.blockIndexStmt, entryBlockStmt: this.entryBlockStmt};
  }

  /** Pure in-memory classification (0 SQLite queries). */
  classifyWord(word: string): SpellWordTier {
    this.assertOpen();
    return this.lexicon.classifyWord(word);
  }

  /** Lazy decoded ranked core words bucket for Damerau-Levenshtein spelling suggestions (16-bucket LRU). */
  getRankedBucket(wordLength: number): readonly RankedWordEntry[] {
    this.assertOpen();
    const cached = this.rankedBucketCache.get(wordLength);
    if (cached !== undefined) {
      this.rankedBucketCache.delete(wordLength);
      this.rankedBucketCache.set(wordLength, cached);
      return cached;
    }
    const decoded = this.lexicon.decodeRankedBucket(wordLength);
    this.rankedBucketCache.set(wordLength, decoded);
    if (this.rankedBucketCache.size > MAX_RANKED_BUCKETS_CACHED) {
      const oldest = this.rankedBucketCache.keys().next().value;
      if (oldest !== undefined) this.rankedBucketCache.delete(oldest);
    }
    return decoded;
  }

  private readBlock(blockId: number): readonly DefinitionBlockSlot[] {
    const cached = this.blockCache.get(blockId);
    if (cached !== undefined) {
      this.blockCache.delete(blockId);
      this.blockCache.set(blockId, cached);
      return cached;
    }
    const {entryBlockStmt} = this.ensureSqliteOpen();
    const row = entryBlockStmt.get(blockId) as {readonly payload_deflate?: unknown} | undefined;
    if (!row || !(row.payload_deflate instanceof Uint8Array)) {
      throw new Error(`DICTIONARY_V3_BLOCK_MISSING_OR_CORRUPT: ${blockId}`);
    }
    let inflated: Buffer;
    try {
      inflated = inflateRawSync(row.payload_deflate);
    } catch (cause) {
      throw new Error(`DICTIONARY_V3_BLOCK_INFLATE_FAILED: ${blockId}`, {cause});
    }
    let jsonText: string;
    try {
      jsonText = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(inflated);
    } catch (cause) {
      throw new Error(`DICTIONARY_V3_BLOCK_UTF8_INVALID: ${blockId}`, {cause});
    }
    const slots = parseDefinitionBlockJson(jsonText);
    this.blockCache.set(blockId, slots);
    if (this.blockCache.size > MAX_BLOCK_CACHE_ENTRIES) {
      const oldest = this.blockCache.keys().next().value;
      if (oldest !== undefined) this.blockCache.delete(oldest);
    }
    return slots;
  }

  /** Point lookup from readonly `definitions.sqlite3` via sparse `block_index` + 16-block deflate LRU. */
  readSlot(word: string): DictionaryV3Slot | undefined {
    const {blockIndexStmt} = this.ensureSqliteOpen();
    const row = blockIndexStmt.get(word) as {readonly block_id?: unknown} | undefined;
    if (!row) return undefined;
    const blockId = typeof row.block_id === 'bigint' ? Number(row.block_id) : row.block_id;
    if (typeof blockId !== 'number' || !Number.isSafeInteger(blockId) || blockId < 0) {
      throw new Error('DICTIONARY_V3_WORD_INDEX_CORRUPT');
    }
    const slots = this.readBlock(blockId);
    let matched: DefinitionBlockSlot | undefined;
    for (const candidate of slots) {
      if (candidate[0] === word) {
        matched = candidate;
        break;
      }
    }
    if (!matched) return undefined;
    const [, rawEntries, lemmas, variants] = matched;
    const entries: DictionaryV3Entry[] = rawEntries.map(tuple => ({
      word: tuple[0],
      phonetic: tuple[1],
      translation: tuple[2],
      definition: tuple[3],
      exchange: tuple[4],
    }));
    return {entries, lemmas, variants};
  }

  /** Synchronously releases the readonly SQLite FD and clears block/bucket caches. Idempotent. */
  close(): void {
    this.closed = true;
    this.blockIndexStmt = null;
    this.entryBlockStmt = null;
    this.blockCache.clear();
    this.rankedBucketCache.clear();
    const db = this.db;
    this.db = null;
    if (db !== null) {
      try {
        db.close();
      } catch {
        // Ignore already-closed errors during teardown.
      }
    }
  }
}
