/**
 * Pure TypeScript binary codec and Front-Coding lookup primitives for `ecdict-v3`.
 *
 * Binary layout of uncompressed `spell-lexicon.bin` (stored gzipped as `spell-lexicon.bin.gz`):
 *
 * Header (40 bytes, Little-Endian):
 *   [0..7]   ASCII magic "RASPLV03"
 *   [8..11]  u32 formatVersion (= 3)
 *   [12..15] u32 blockSize (B, e.g. 64; range 1..4096)
 *   [16..19] u32 baseWordCount
 *   [20..23] u32 baseSectionByteLength
 *   [24..27] u32 expandedWordCount
 *   [28..31] u32 expandedBlockCount (= ceil(expandedWordCount / blockSize))
 *   [32..35] u32 expandedDataByteLength
 *   [36..39] u32 rankedBucketCount
 *
 * Section 1 — baseWords (`baseSectionByteLength` bytes):
 *   Strictly ascending unique ASCII words (bytes 0x20..0x7e, length 1..255).
 *   Each entry: [commonPrefixLen: u8][suffixLen: u8][suffix ASCII bytes]
 *   Entry 0 has commonPrefixLen = 0.
 *
 * Section 2 — expandedWords (`expandedDataByteLength` bytes):
 *   Strictly ascending unique ASCII words (bytes 0x20..0x7e, length 1..255),
 *   partitioned into `expandedBlockCount` blocks of at most `blockSize` words.
 *   In each block:
 *     - Word 0:      [wordLen: u8][word ASCII bytes]
 *     - Word 1..k-1: [commonPrefixLen: u8][suffixLen: u8][suffix ASCII bytes]
 *                    where commonPrefixLen is the exact LCP with the previous word.
 *
 * Section 3 — rankedCoreWords (`rankedBucketCount` length buckets):
 *   For each bucket (ascending by wordLength):
 *     - [wordLength: u8]        (3..32)
 *     - [wordCount: u32 LE]
 *     - [bucketByteLength: u32 LE]
 *     - payload (`bucketByteLength` bytes):
 *       Strictly ascending unique lowercase ASCII words of exact length `wordLength`:
 *       [commonPrefixLen: u8][suffix bytes (wordLength - commonPrefixLen)][rank: unsigned LEB128 varint]
 */

export const SPELL_LEXICON_MAGIC = 'RASPLV03';
export const SPELL_LEXICON_FORMAT_VERSION = 3;
export const SPELL_LEXICON_HEADER_BYTES = 40;
export const DEFAULT_SPELL_BLOCK_SIZE = 64;
export const DEFAULT_DEFINITIONS_BLOCK_SIZE = 32;
export const MIN_SPELL_BLOCK_SIZE = 1;
export const MAX_SPELL_BLOCK_SIZE = 4096;
export const MIN_SPELL_WORD_LENGTH = 2;
export const MAX_SPELL_WORD_LENGTH = 48;
export const MIN_RANKED_WORD_LENGTH = 3;
export const MAX_RANKED_WORD_LENGTH = 32;
export const MAX_ASCII_WORD_LENGTH = 255;

export const SPELL_LEXICON_WORD_PATTERN = /^[a-z]+(?:['-][a-z]+)*$/;

/** Exact 44 two-letter core words matching `ecdict-v2` (`services/core/src/dictionary.mts`). */
export const CORE_TWO_LETTER_WORDS: ReadonlySet<string> = new Set([
  'al', 'am', 'an', 'as', 'at', 'be', 'by', 'cf', 'do', 'dr', 'eg', 'et', 'ex',
  'go', 'he', 'hi', 'id', 'ie', 'if', 'in', 'is', 'it', 'me', 'mr', 'ms', 'mu',
  'my', 'no', 'nu', 'of', 'oh', 'ok', 'on', 'or', 'ox', 'pi', 're', 'so', 'to',
  'up', 'us', 'vs', 'we', 'xi',
]);

export const IRREGULAR_CONTRACTION_STEMS: Readonly<Record<string, string>> = {
  "won't": 'will',
  "can't": 'can',
  "shan't": 'shall',
  "ain't": 'be',
};

export const CONTRACTION_PATTERN = /^([a-z]+)(?:n't|'re|'ve|'ll|'d|'m|'s)$/u;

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
  readonly source: 'ECDICT';
  readonly ref: string;
  readonly corpus: string;
  readonly sourceSha256: string;
  readonly sourceArchiveSha256: string;
  readonly fallbackSha256: string;
  readonly entryCount: number;
  readonly primaryEntryCount: number;
  readonly fallbackEntryCount: number;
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

export interface SpellLexiconInput {
  readonly baseWords: Iterable<string>;
  readonly expandedWords: Iterable<string>;
  readonly rankedCoreWords: ReadonlyMap<number, readonly RankedWordEntry[]>;
  readonly blockSize?: number;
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

const MAGIC_BYTES = Uint8Array.from(SPELL_LEXICON_MAGIC, ch => ch.charCodeAt(0));

export function isAsciiWord(word: string): boolean {
  if (word.length === 0 || word.length > MAX_ASCII_WORD_LENGTH) return false;
  for (let i = 0; i < word.length; i += 1) {
    const code = word.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

export function isSpellCheckableWord(word: string): boolean {
  return word.length >= MIN_SPELL_WORD_LENGTH
    && word.length <= MAX_SPELL_WORD_LENGTH
    && SPELL_LEXICON_WORD_PATTERN.test(word);
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length, MAX_ASCII_WORD_LENGTH);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function assertValidAsciiByte(byte: number, context: string): void {
  if (byte < 0x20 || byte > 0x7e) {
    throw new Error(`DICTIONARY_V3_INVALID_ASCII: ${context}`);
  }
}

function encodeVarint(value: number, target: number[]): void {
  if (!Number.isInteger(value) || value <= 0 || value > 0x7fff_ffff) {
    throw new Error(`DICTIONARY_V3_INVALID_RANK: ${value}`);
  }
  let v = value >>> 0;
  while (v >= 0x80) {
    target.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  target.push(v);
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

function decodeAsciiString(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function prepareSortedUniqueAsciiWords(words: Iterable<string>, sectionName: string): string[] {
  const unique = new Set<string>();
  for (const word of words) {
    if (!isAsciiWord(word)) {
      throw new Error(`DICTIONARY_V3_NON_ASCII_WORD: ${sectionName} (${JSON.stringify(word)})`);
    }
    unique.add(word);
  }
  const sorted = [...unique];
  sorted.sort(compareAscii);
  return sorted;
}

/**
 * Encode `baseWords`, `expandedWords`, and `rankedCoreWords` into the compact
 * `RASPLV03` binary buffer (uncompressed; gzip before persisting to disk).
 */
export function encodeSpellLexicon(input: SpellLexiconInput): Uint8Array {
  const blockSize = input.blockSize ?? DEFAULT_SPELL_BLOCK_SIZE;
  if (!Number.isInteger(blockSize) || blockSize < MIN_SPELL_BLOCK_SIZE || blockSize > MAX_SPELL_BLOCK_SIZE) {
    throw new Error(`DICTIONARY_V3_INVALID_BLOCK_SIZE: ${blockSize}`);
  }

  const baseWords = prepareSortedUniqueAsciiWords(input.baseWords, 'baseWords');
  const expandedWords = prepareSortedUniqueAsciiWords(input.expandedWords, 'expandedWords');

  // Section 1: Front-coded baseWords
  const baseBytes: number[] = [];
  let prevBase = '';
  for (let i = 0; i < baseWords.length; i += 1) {
    const word = baseWords[i]!;
    const prefixLen = i === 0 ? 0 : commonPrefixLength(prevBase, word);
    const suffixLen = word.length - prefixLen;
    baseBytes.push(prefixLen, suffixLen);
    for (let j = prefixLen; j < word.length; j += 1) {
      baseBytes.push(word.charCodeAt(j));
    }
    prevBase = word;
  }

  // Section 2: Blocked front-coded expandedWords
  const expandedBytes: number[] = [];
  const expandedBlockCount = expandedWords.length === 0 ? 0 : Math.ceil(expandedWords.length / blockSize);
  for (let blockIndex = 0; blockIndex < expandedBlockCount; blockIndex += 1) {
    const start = blockIndex * blockSize;
    const end = Math.min(start + blockSize, expandedWords.length);
    const firstWord = expandedWords[start]!;
    expandedBytes.push(firstWord.length);
    for (let j = 0; j < firstWord.length; j += 1) {
      expandedBytes.push(firstWord.charCodeAt(j));
    }
    let prev = firstWord;
    for (let i = start + 1; i < end; i += 1) {
      const word = expandedWords[i]!;
      const prefixLen = commonPrefixLength(prev, word);
      const suffixLen = word.length - prefixLen;
      expandedBytes.push(prefixLen, suffixLen);
      for (let j = prefixLen; j < word.length; j += 1) {
        expandedBytes.push(word.charCodeAt(j));
      }
      prev = word;
    }
  }

  // Section 3: Length-bucketed front-coded rankedCoreWords
  const bucketLengths = [...input.rankedCoreWords.keys()].sort((a, b) => a - b);
  const encodedBuckets: { readonly wordLength: number; readonly wordCount: number; readonly payload: Uint8Array }[] = [];
  let rankedSectionTotalBytes = 0;
  for (const wordLength of bucketLengths) {
    if (!Number.isInteger(wordLength) || wordLength < MIN_RANKED_WORD_LENGTH || wordLength > MAX_RANKED_WORD_LENGTH) {
      throw new Error(`DICTIONARY_V3_INVALID_RANKED_LENGTH: ${wordLength}`);
    }
    const rawEntries = input.rankedCoreWords.get(wordLength) ?? [];
    if (rawEntries.length === 0) continue;
    const dedup = new Map<string, number>();
    for (const [word, rank] of rawEntries) {
      if (word.length !== wordLength || !/^[a-z]+$/.test(word)) {
        throw new Error(`DICTIONARY_V3_INVALID_RANKED_WORD: ${word} (expected length ${wordLength})`);
      }
      if (!Number.isInteger(rank) || rank <= 0) {
        throw new Error(`DICTIONARY_V3_INVALID_RANK: ${word}=${rank}`);
      }
      const existing = dedup.get(word);
      if (existing === undefined || rank < existing) dedup.set(word, rank);
    }
    const sortedEntries = [...dedup.entries()].sort(([a], [b]) => compareAscii(a, b));
    const bucketBytes: number[] = [];
    let prev = '';
    for (let i = 0; i < sortedEntries.length; i += 1) {
      const [word, rank] = sortedEntries[i]!;
      const prefixLen = i === 0 ? 0 : commonPrefixLength(prev, word);
      bucketBytes.push(prefixLen);
      for (let j = prefixLen; j < wordLength; j += 1) {
        bucketBytes.push(word.charCodeAt(j));
      }
      encodeVarint(rank, bucketBytes);
      prev = word;
    }
    const payload = Uint8Array.from(bucketBytes);
    encodedBuckets.push({ wordLength, wordCount: sortedEntries.length, payload });
    rankedSectionTotalBytes += 1 + 4 + 4 + payload.byteLength;
  }

  // Assemble full buffer
  const totalBytes = SPELL_LEXICON_HEADER_BYTES + baseBytes.length + expandedBytes.length + rankedSectionTotalBytes;
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);

  output.set(MAGIC_BYTES, 0);
  view.setUint32(8, SPELL_LEXICON_FORMAT_VERSION, true);
  view.setUint32(12, blockSize, true);
  view.setUint32(16, baseWords.length, true);
  view.setUint32(20, baseBytes.length, true);
  view.setUint32(24, expandedWords.length, true);
  view.setUint32(28, expandedBlockCount, true);
  view.setUint32(32, expandedBytes.length, true);
  view.setUint32(36, encodedBuckets.length, true);

  let cursor = SPELL_LEXICON_HEADER_BYTES;
  output.set(baseBytes, cursor);
  cursor += baseBytes.length;
  output.set(expandedBytes, cursor);
  cursor += expandedBytes.length;

  for (const bucket of encodedBuckets) {
    output[cursor++] = bucket.wordLength;
    view.setUint32(cursor, bucket.wordCount, true);
    cursor += 4;
    view.setUint32(cursor, bucket.payload.byteLength, true);
    cursor += 4;
    output.set(bucket.payload, cursor);
    cursor += bucket.payload.byteLength;
  }

  return output;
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

  const { expandedData: data, expandedBlockOffsets: offsets, expandedBlockCount: blockCount, blockSize } = index;

  // 1. Binary search over block first-words to find largest block with firstWord <= word.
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

  // 2. Linear scan inside `targetBlock` using monotonic `matchedPrefixLen` with early exit.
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

    if (commonPrefix < matchedPrefixLen) {
      // Previous word matched `word` further than `commonPrefix`, and curr > prev at `commonPrefix`,
      // so curr[commonPrefix] > prev[commonPrefix] === word[commonPrefix] => curr > word.
      return false;
    }
    if (commonPrefix > matchedPrefixLen) {
      // curr shares prev[0..matchedPrefixLen], so curr < word still holds unchanged.
      continue;
    }

    // commonPrefix === matchedPrefixLen: compare suffix against word[matchedPrefixLen..].
    const remainingWord = wordLen - matchedPrefixLen;
    const minRem = Math.min(suffixLen, remainingWord);
    let k = 0;
    while (k < minRem && data[suffixStart + k] === word.charCodeAt(matchedPrefixLen + k)) k += 1;
    matchedPrefixLen += k;

    if (k === suffixLen && matchedPrefixLen === wordLen) {
      return true;
    }
    if (k < suffixLen && (matchedPrefixLen === wordLen || data[suffixStart + k]! > word.charCodeAt(matchedPrefixLen))) {
      return false;
    }
    // Otherwise curr < word; continue scanning.
  }

  return false;
}

/**
 * Lazily decode a single length bucket of `(word, rank)` entries from Section 3.
 */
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

/**
 * Decode and strictly validate an uncompressed `RASPLV03` binary buffer.
 * Copies Section 2 and Section 3 slices so Section 1 raw bytes can be garbage-collected
 * once `baseWords` is populated into a `Set<string>`.
 */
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

  // Decode Section 1 -> Set<string>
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

  // Validate Section 2 and build block offset table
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

  // Index Section 3 buckets lazily (without decoding strings yet)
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
    rankedBuckets.set(wordLength, { wordLength, wordCount, offset: rPos, byteLength });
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
      if (hasExpandedWord(lexicon, word)) return 'expanded';
      return 'unknown';
    },
    decodeRankedBucket(wordLength: number): readonly RankedWordEntry[] {
      return decodeRankedBucket(lexicon, wordLength);
    },
  };

  return lexicon;
}

/**
 * Validate and parse a decompressed JSON array from `entry_blocks.payload_deflate`.
 * Each element is a 4-tuple: `[word, entries, lemmas, variants]`.
 */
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
