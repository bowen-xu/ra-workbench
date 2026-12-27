/**
 * Browser / preview Front-Coding `RASPLV03` (`ecdict-v3/spell-lexicon.bin.gz`) decoder.
 * Avoids downloading and main-thread `JSON.parse()`-ing hundreds of megabytes of
 * legacy `ecdict-v2` JSON shards during live spell-checking in web/plugin previews.
 */

const SPELL_LEXICON_MAGIC = "RASPLV03";
const SPELL_LEXICON_FORMAT_VERSION = 3;
const SPELL_LEXICON_HEADER_BYTES = 40;
const MIN_SPELL_BLOCK_SIZE = 1;
const MAX_SPELL_BLOCK_SIZE = 4096;
const MIN_RANKED_WORD_LENGTH = 3;
const MAX_RANKED_WORD_LENGTH = 32;
const MAX_ASCII_WORD_LENGTH = 255;
const MAX_V3_SPELL_GZIP_BYTES = 32 * 1024 * 1024;
const MAX_RANKED_BUCKETS_CACHED = 16;

const MAGIC_BYTES = Uint8Array.from(SPELL_LEXICON_MAGIC, (ch) => ch.charCodeAt(0));

const IRREGULAR_CONTRACTION_STEMS: Readonly<Record<string, string>> = {
  "won't": "will",
  "can't": "can",
  "shan't": "shall",
  "ain't": "be",
};

const CONTRACTION_PATTERN = /^([a-z]+)(?:n't|'re|'ve|'ll|'d|'m|'s)$/u;

export type RankedWordEntry = readonly [word: string, rank: number];
export type SpellWordTier = "base" | "expanded" | "unknown";

interface DecodedRankedBucketMeta {
  readonly wordLength: number;
  readonly wordCount: number;
  readonly offset: number;
  readonly byteLength: number;
}

export interface BrowserSpellLexiconV3 {
  classifyWord(word: string): SpellWordTier;
  getRankedBucket(wordLength: number): readonly RankedWordEntry[];
}

export interface SpellLexiconV3ManifestFile {
  readonly bytes: number;
  readonly sha256: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeV3SpellFileMeta(manifestJson: unknown): SpellLexiconV3ManifestFile | null {
  if (
    !isRecord(manifestJson)
    || manifestJson.format !== 3
    || manifestJson.version !== "ecdict-v3"
    || manifestJson.schema !== "hybrid-sqlite-frontcoding-v3"
    || !isRecord(manifestJson.files)
  ) {
    return null;
  }
  const spellFile = manifestJson.files["spell-lexicon.bin.gz"];
  if (
    !isRecord(spellFile)
    || typeof spellFile.bytes !== "number"
    || !Number.isInteger(spellFile.bytes)
    || spellFile.bytes < 1
    || spellFile.bytes > MAX_V3_SPELL_GZIP_BYTES
    || typeof spellFile.sha256 !== "string"
    || !/^[0-9a-f]{64}$/u.test(spellFile.sha256)
  ) {
    throw new Error("本地 v3 拼写词库索引损坏。");
  }
  return { bytes: spellFile.bytes, sha256: spellFile.sha256 };
}

export async function gunzipBytes(compressed: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前运行环境不支持 DecompressionStream('gzip')。");
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function assertValidAsciiByte(byte: number, context: string): void {
  if (byte < 0x20 || byte > 0x7e) {
    throw new Error(`DICTIONARY_V3_INVALID_ASCII: ${context}`);
  }
}

function decodeAsciiString(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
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
      if (result <= 0) throw new Error("DICTIONARY_V3_INVALID_RANK_VALUE");
      return [result >>> 0, pos] as const;
    }
    shift += 7;
    if (shift >= 35) throw new Error("DICTIONARY_V3_VARINT_OVERFLOW");
  }
  throw new Error("DICTIONARY_V3_TRUNCATED_VARINT");
}

function hasExpandedWord(
  data: Uint8Array,
  offsets: Uint32Array,
  expandedWordCount: number,
  blockCount: number,
  blockSize: number,
  word: string,
): boolean {
  const wordLen = word.length;
  if (wordLen === 0 || wordLen > MAX_ASCII_WORD_LENGTH || expandedWordCount === 0 || blockCount === 0) {
    return false;
  }
  for (let i = 0; i < wordLen; i += 1) {
    const code = word.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }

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

  const blockWordCount = targetBlock === blockCount - 1 ? expandedWordCount - targetBlock * blockSize : blockSize;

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

export function decodeBrowserSpellLexiconV3(bytes: Uint8Array): BrowserSpellLexiconV3 {
  if (bytes.byteLength < SPELL_LEXICON_HEADER_BYTES) {
    throw new Error("DICTIONARY_V3_TRUNCATED_HEADER");
  }
  for (let i = 0; i < MAGIC_BYTES.length; i += 1) {
    if (bytes[i] !== MAGIC_BYTES[i]) {
      throw new Error("DICTIONARY_V3_INVALID_MAGIC");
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
    throw new Error("DICTIONARY_V3_CORRUPT_BLOCK_COUNT");
  }

  const baseStart = SPELL_LEXICON_HEADER_BYTES;
  const expandedStart = baseStart + baseSectionByteLength;
  const rankedStart = expandedStart + expandedDataByteLength;
  if (rankedStart > bytes.byteLength) {
    throw new Error("DICTIONARY_V3_TRUNCATED_SECTIONS");
  }

  const baseWords = new Set<string>();
  const baseScratch = new Uint8Array(MAX_ASCII_WORD_LENGTH);
  let pos = baseStart;
  let prevLen = 0;
  for (let i = 0; i < baseWordCount; i += 1) {
    if (pos + 2 > expandedStart) throw new Error("DICTIONARY_V3_TRUNCATED_BASE_ENTRY");
    const prefixLen = bytes[pos++]!;
    const suffixLen = bytes[pos++]!;
    if ((i === 0 && prefixLen !== 0) || prefixLen > prevLen || suffixLen === 0 || prefixLen + suffixLen > MAX_ASCII_WORD_LENGTH) {
      throw new Error("DICTIONARY_V3_CORRUPT_BASE_ENTRY");
    }
    if (pos + suffixLen > expandedStart) throw new Error("DICTIONARY_V3_TRUNCATED_BASE_SUFFIX");
    for (let j = 0; j < suffixLen; j += 1) {
      const byte = bytes[pos++]!;
      assertValidAsciiByte(byte, "baseWords");
      baseScratch[prefixLen + j] = byte;
    }
    prevLen = prefixLen + suffixLen;
    baseWords.add(decodeAsciiString(baseScratch, 0, prevLen));
  }
  if (pos !== expandedStart) {
    throw new Error("DICTIONARY_V3_TRAILING_BASE_BYTES");
  }

  const expandedData = bytes.slice(expandedStart, rankedStart);
  const expandedBlockOffsets = new Uint32Array(expandedBlockCount);
  let expPos = 0;
  for (let b = 0; b < expandedBlockCount; b += 1) {
    if (expPos >= expandedDataByteLength) throw new Error("DICTIONARY_V3_TRUNCATED_EXPANDED_BLOCK");
    expandedBlockOffsets[b] = expPos;
    const firstLen = expandedData[expPos++]!;
    if (firstLen === 0 || expPos + firstLen > expandedDataByteLength) {
      throw new Error("DICTIONARY_V3_CORRUPT_EXPANDED_FIRST_WORD");
    }
    for (let j = 0; j < firstLen; j += 1) {
      assertValidAsciiByte(expandedData[expPos++]!, "expandedWords.first");
    }
    let blockPrevLen = firstLen;
    const countInBlock = b === expandedBlockCount - 1 ? expandedWordCount - b * blockSize : blockSize;
    for (let i = 1; i < countInBlock; i += 1) {
      if (expPos + 2 > expandedDataByteLength) throw new Error("DICTIONARY_V3_TRUNCATED_EXPANDED_ENTRY");
      const prefixLen = expandedData[expPos++]!;
      const suffixLen = expandedData[expPos++]!;
      if (prefixLen > blockPrevLen || suffixLen === 0 || prefixLen + suffixLen > MAX_ASCII_WORD_LENGTH) {
        throw new Error("DICTIONARY_V3_CORRUPT_EXPANDED_ENTRY");
      }
      if (expPos + suffixLen > expandedDataByteLength) throw new Error("DICTIONARY_V3_TRUNCATED_EXPANDED_SUFFIX");
      for (let j = 0; j < suffixLen; j += 1) {
        assertValidAsciiByte(expandedData[expPos++]!, "expandedWords.suffix");
      }
      blockPrevLen = prefixLen + suffixLen;
    }
  }
  if (expPos !== expandedDataByteLength) {
    throw new Error("DICTIONARY_V3_TRAILING_EXPANDED_BYTES");
  }

  const rankedData = bytes.slice(rankedStart);
  const rankedView = new DataView(rankedData.buffer, rankedData.byteOffset, rankedData.byteLength);
  const rankedBuckets = new Map<number, DecodedRankedBucketMeta>();
  let rPos = 0;
  for (let i = 0; i < rankedBucketCount; i += 1) {
    if (rPos + 9 > rankedData.byteLength) throw new Error("DICTIONARY_V3_TRUNCATED_RANKED_HEADER");
    const wordLength = rankedData[rPos++]!;
    const wordCount = rankedView.getUint32(rPos, true);
    rPos += 4;
    const byteLength = rankedView.getUint32(rPos, true);
    rPos += 4;
    if (wordLength < MIN_RANKED_WORD_LENGTH || wordLength > MAX_RANKED_WORD_LENGTH || wordCount === 0 || rankedBuckets.has(wordLength)) {
      throw new Error("DICTIONARY_V3_CORRUPT_RANKED_HEADER");
    }
    if (rPos + byteLength > rankedData.byteLength) {
      throw new Error("DICTIONARY_V3_TRUNCATED_RANKED_PAYLOAD");
    }
    rankedBuckets.set(wordLength, { wordLength, wordCount, offset: rPos, byteLength });
    rPos += byteLength;
  }
  if (rPos !== rankedData.byteLength) {
    throw new Error("DICTIONARY_V3_TRAILING_FILE_BYTES");
  }

  const decodedRankedCache = new Map<number, readonly RankedWordEntry[]>();

  return {
    classifyWord(word: string): SpellWordTier {
      if (baseWords.has(word)) return "base";
      if (hasExpandedWord(expandedData, expandedBlockOffsets, expandedWordCount, expandedBlockCount, blockSize, word)) {
        const irregularStem = IRREGULAR_CONTRACTION_STEMS[word];
        if (irregularStem !== undefined && baseWords.has(irregularStem)) return "base";
        const match = CONTRACTION_PATTERN.exec(word);
        if (match && baseWords.has(match[1]!)) return "base";
        return "expanded";
      }
      return "unknown";
    },
    getRankedBucket(wordLength: number): readonly RankedWordEntry[] {
      const cached = decodedRankedCache.get(wordLength);
      if (cached) {
        decodedRankedCache.delete(wordLength);
        decodedRankedCache.set(wordLength, cached);
        return cached;
      }
      const meta = rankedBuckets.get(wordLength);
      if (!meta) return [];
      const end = meta.offset + meta.byteLength;
      let cur = meta.offset;
      const rows: RankedWordEntry[] = new Array(meta.wordCount);
      const scratch = new Uint8Array(wordLength);

      for (let i = 0; i < meta.wordCount; i += 1) {
        if (cur >= end) throw new Error("DICTIONARY_V3_TRUNCATED_RANKED_BUCKET");
        const prefixLen = rankedData[cur++]!;
        if ((i === 0 && prefixLen !== 0) || (i > 0 && prefixLen >= wordLength)) {
          throw new Error("DICTIONARY_V3_CORRUPT_RANKED_PREFIX");
        }
        const suffixLen = wordLength - prefixLen;
        if (cur + suffixLen > end) throw new Error("DICTIONARY_V3_TRUNCATED_RANKED_SUFFIX");
        for (let j = 0; j < suffixLen; j += 1) {
          const byte = rankedData[cur++]!;
          if (byte < 0x61 || byte > 0x7a) throw new Error("DICTIONARY_V3_CORRUPT_RANKED_CHAR");
          scratch[prefixLen + j] = byte;
        }
        const [rank, nextPos] = decodeVarint(rankedData, cur, end);
        cur = nextPos;
        rows[i] = [decodeAsciiString(scratch, 0, wordLength), rank] as const;
      }
      if (cur !== end) throw new Error("DICTIONARY_V3_TRAILING_RANKED_BYTES");

      decodedRankedCache.set(wordLength, rows);
      if (decodedRankedCache.size > MAX_RANKED_BUCKETS_CACHED) {
        const oldest = decodedRankedCache.keys().next().value;
        if (oldest !== undefined) decodedRankedCache.delete(oldest);
      }
      return rows;
    },
  };
}
