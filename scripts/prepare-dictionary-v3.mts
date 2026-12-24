import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, gzipSync } from 'node:zlib';
import {
  CONTRACTION_PATTERN,
  CORE_TWO_LETTER_WORDS,
  DEFAULT_DEFINITIONS_BLOCK_SIZE,
  DEFAULT_SPELL_BLOCK_SIZE,
  encodeSpellLexicon,
  IRREGULAR_CONTRACTION_STEMS,
  isSpellCheckableWord,
  SPELL_LEXICON_MAGIC,
  type DefinitionBlockSlot,
  type DictionaryV3Manifest,
  type RankedWordEntry,
  type RawEntryTuple,
} from './dictionary-v3-format.mts';
import { SUGGESTION_RANKING_POLICY, spellingRank, stripWord } from './dictionary-suggestions.mts';
import { extractDictionaryArchive } from './extract-dictionary-archive.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ECDICT_REF = 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b';
export const CSV_SHA256 = '1a6947e04785db63613a92e14903cdae7954f7e84860b10e68e5c7cbb3f9c3cf';
export const ARCHIVE_SHA256 = 'f370a0ecb58ada758d9dfe739db1667fd4ed87ed3055a4a7cb6c7054ecdf83d6';
export const EXPANDED_CSV_SHA256 = '88fce01e0a30524192a62e363d47eeb036fa17820d5826121b3b419fd67a3996';
export const CORPUS = 'stardict-with-base-fallback-v1';
export const LICENSE_SHA256 = 'f8552dd246f61a4e064569eae6194a01c6b3d63b03bf27c6ca863593c549ed0f';
export const EXPECTED_PRIMARY_ENTRY_COUNT = 3_402_564;
export const EXPECTED_FALLBACK_ENTRY_COUNT = 612;
export const EXPECTED_TOTAL_ENTRY_COUNT = 3_403_176;

export interface MutableDictionarySlot {
  readonly e: RawEntryTuple[];
  readonly l: string[];
  s?: string[];
}

export interface ParsedDictionaryCorpus {
  readonly slots: Map<string, MutableDictionarySlot>;
  readonly spellingWords: Map<string, number>;
  readonly entryCount: number;
  readonly primaryEntryCount: number;
  readonly fallbackEntryCount: number;
}

export interface BuildDictionaryV3Options {
  readonly fallbackCsvPath?: string;
  readonly spellBlockSize?: number;
  readonly definitionsBlockSize?: number;
  readonly deflateLevel?: number;
}

export interface PrepareDictionaryV3Options {
  readonly destination?: string;
  readonly spellBlockSize?: number;
  readonly definitionsBlockSize?: number;
  readonly force?: boolean;
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function normalizeWord(text: string): string {
  return text.normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–]/g, '-')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Small streaming RFC 4180 CSV parser matching `prepare-dictionary.mts` byte-for-byte. */
async function* csvRecords(stream: AsyncIterable<Uint8Array>): AsyncGenerator<string[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let field = '';
  let record: string[] = [];
  let quoted = false;
  let afterQuote = false;
  let skipLf = false;
  let sawInput = false;

  const finishRecord = function* (): Generator<string[]> {
    record.push(field);
    field = '';
    const next = record;
    record = [];
    skipLf = true;
    if (!(next.length === 1 && next[0] === '')) yield next;
  };

  const consume = function* (text: string): Generator<string[]> {
    for (const character of text) {
      sawInput = true;
      if (skipLf) {
        skipLf = false;
        if (character === '\n') continue;
      }
      if (quoted) {
        if (character === '"') {
          quoted = false;
          afterQuote = true;
        } else {
          field += character;
        }
        continue;
      }
      if (afterQuote) {
        if (character === '"') {
          field += '"';
          quoted = true;
          afterQuote = false;
          continue;
        }
        if (character === ',') {
          record.push(field);
          field = '';
          afterQuote = false;
          continue;
        }
        if (character === '\n' || character === '\r') {
          afterQuote = false;
          yield* finishRecord();
          if (character === '\n') skipLf = false;
          continue;
        }
        if (/\s/u.test(character)) continue;
        throw new Error('ECDICT_CSV_INVALID_QUOTE');
      }
      if (character === '"' && field === '') {
        quoted = true;
        continue;
      }
      if (character === ',') {
        record.push(field);
        field = '';
        continue;
      }
      if (character === '\n' || character === '\r') {
        yield* finishRecord();
        if (character === '\n') skipLf = false;
        continue;
      }
      field += character;
    }
  };

  for await (const chunk of stream) yield* consume(decoder.decode(chunk, { stream: true }));
  yield* consume(decoder.decode());
  if (quoted) throw new Error('ECDICT_CSV_UNTERMINATED_QUOTE');
  if (afterQuote || field !== '' || record.length > 0 || (sawInput && !skipLf)) {
    record.push(field);
    if (!(record.length === 1 && record[0] === '')) yield record;
  }
}

function isValidSlot(slot: MutableDictionarySlot): boolean {
  if (slot.l.length > 0) return true;
  for (const entry of slot.e) {
    if (entry[2].trim().length > 0 || entry[3].trim().length > 0 || entry[4].trim().length > 0) {
      return true;
    }
  }
  return false;
}

function isBaseLexiconSlot(word: string, slot: MutableDictionarySlot, coreWords: ReadonlySet<string>): boolean {
  if (coreWords.has(word) || CORE_TWO_LETTER_WORDS.has(word)) return true;
  for (const lemma of slot.l) {
    if (coreWords.has(lemma) || CORE_TWO_LETTER_WORDS.has(lemma)) return true;
  }
  const irregularStem = IRREGULAR_CONTRACTION_STEMS[word];
  if (irregularStem !== undefined && (coreWords.has(irregularStem) || CORE_TWO_LETTER_WORDS.has(irregularStem))) {
    return true;
  }
  const match = CONTRACTION_PATTERN.exec(word);
  if (match) {
    const stem = match[1]!;
    if (coreWords.has(stem) || CORE_TWO_LETTER_WORDS.has(stem)) return true;
  }
  return false;
}

export async function parseDictionaryCorpus(
  csvPath: string,
  fallbackCsvPath?: string,
): Promise<ParsedDictionaryCorpus> {
  const slots = new Map<string, MutableDictionarySlot>();
  const spellingWords = new Map<string, number>();

  function getOrCreateSlot(word: string): MutableDictionarySlot {
    let slot = slots.get(word);
    if (!slot) {
      slot = { e: [], l: [] };
      slots.set(word, slot);
    }
    return slot;
  }

  let entryCount = 0;
  let primaryEntryCount = 0;
  let fallbackEntryCount = 0;

  const paths = fallbackCsvPath ? [csvPath, fallbackCsvPath] : [csvPath];
  for (const [index, filePath] of paths.entries()) {
    let header: string[] | undefined;
    for await (const fields of csvRecords(createReadStream(filePath))) {
      if (header === undefined) {
        header = fields.map((value, headerIndex) => headerIndex === 0 ? value.replace(/^\uFEFF/u, '') : value);
        continue;
      }
      const columns = header;
      if (fields.length !== columns.length) throw new Error('ECDICT_CSV_COLUMN_COUNT');
      const row = Object.fromEntries(columns.map((name, headerIndex) => [name, fields[headerIndex] ?? ''])) as Record<string, string>;
      const word = normalizeWord(row.word ?? '');
      if (!word) throw new Error('ECDICT contains an empty word');
      if (index > 0) {
        const existing = slots.get(word);
        if (existing && existing.e.length > 0) continue;
      }
      const entryWord = row.word ?? '';
      const phonetic = row.phonetic ?? '';
      const translation = row.translation ?? '';
      const definition = row.definition ?? '';
      const exchange = row.exchange ?? '';

      getOrCreateSlot(word).e.push([entryWord, phonetic, translation, definition, exchange]);

      const stripped = stripWord(word);
      if (stripped && stripped !== word && /^[a-z0-9][a-z0-9 '\-./()]*$/i.test(word) && word.length <= 100) {
        const strippedSlot = getOrCreateSlot(stripped);
        const variants = strippedSlot.s ??= [];
        if (variants.length < 32 && !variants.includes(word)) variants.push(word);
      }

      const rank = spellingRank(row, word);
      if (rank !== undefined) {
        const current = spellingWords.get(word);
        if (current === undefined || rank < current) spellingWords.set(word, rank);
      }

      if (exchange.length > 0) {
        for (const part of exchange.split('/')) {
          const colon = part.indexOf(':');
          if (colon < 1) continue;
          const type = part.slice(0, colon);
          if (type !== 'p' && type !== 'd' && type !== 'i' && type !== '3'
            && type !== 'r' && type !== 't' && type !== 's' && type !== '0') {
            continue;
          }
          for (const form of part.slice(colon + 1).split(',')) {
            const target = normalizeWord(form);
            if (!target || target === word) continue;
            const from = type === '0' ? word : target;
            const lemma = type === '0' ? target : word;
            const links = getOrCreateSlot(from).l;
            if (!links.includes(lemma)) links.push(lemma);
          }
        }
      }

      entryCount += 1;
      if (index === 0) primaryEntryCount += 1;
      else fallbackEntryCount += 1;
    }
  }

  return { slots, spellingWords, entryCount, primaryEntryCount, fallbackEntryCount };
}

export async function buildDictionaryV3FromCorpus(
  corpus: ParsedDictionaryCorpus,
  outputDirectory: string,
  licenseText: string,
  options: Omit<BuildDictionaryV3Options, 'fallbackCsvPath'> = {},
): Promise<DictionaryV3Manifest> {
  const spellBlockSize = options.spellBlockSize ?? DEFAULT_SPELL_BLOCK_SIZE;
  const definitionsBlockSize = options.definitionsBlockSize ?? DEFAULT_DEFINITIONS_BLOCK_SIZE;
  const deflateLevel = options.deflateLevel ?? 6;

  await mkdir(outputDirectory, { recursive: true });

  // 1. Classify spell-checkable words into baseWords & expandedWords (exact v2 parity)
  const coreWords = new Set<string>(corpus.spellingWords.keys());
  const baseWords: string[] = [];
  const expandedWords: string[] = [];

  for (const [word, slot] of corpus.slots) {
    if (!isValidSlot(slot)) continue;
    if (!isSpellCheckableWord(word)) continue;
    if (isBaseLexiconSlot(word, slot, coreWords)) {
      baseWords.push(word);
    } else {
      expandedWords.push(word);
    }
  }

  // Group ranked core words by length (3..32)
  const rankedCoreWords = new Map<number, RankedWordEntry[]>();
  for (const [word, rank] of corpus.spellingWords) {
    let list = rankedCoreWords.get(word.length);
    if (!list) {
      list = [];
      rankedCoreWords.set(word.length, list);
    }
    list.push([word, rank]);
  }

  // 2. Encode & gzip spell-lexicon.bin.gz
  const spellBinary = encodeSpellLexicon({
    baseWords,
    expandedWords,
    rankedCoreWords,
    blockSize: spellBlockSize,
  });
  const spellGzip = gzipSync(spellBinary, { level: 9 });
  const spellPath = resolve(outputDirectory, 'spell-lexicon.bin.gz');
  await writeFile(spellPath, spellGzip);

  // 3. Build standalone readonly definitions.sqlite3
  const sqlitePath = resolve(outputDirectory, 'definitions.sqlite3');
  await rm(sqlitePath, { force: true });

  // Sort in exact UTF-8 byte order (identical to SQLite BINARY collation)
  const sortedWords = [...corpus.slots.keys()].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  const wordCount = sortedWords.length;
  const blockCount = Math.ceil(wordCount / definitionsBlockSize);

  const db = new DatabaseSync(sqlitePath);
  const contentHasher = createHash('sha256');
  try {
    db.exec(`
      PRAGMA page_size = 4096;
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      PRAGMA temp_store = MEMORY;

      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE entry_blocks (
        block_id INTEGER PRIMARY KEY,
        payload_deflate BLOB NOT NULL
      );

      CREATE TABLE block_index (
        first_word TEXT PRIMARY KEY,
        block_id INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);

    const insertBlock = db.prepare('INSERT INTO entry_blocks (block_id, payload_deflate) VALUES (?, ?)');
    const insertBlockIndex = db.prepare('INSERT INTO block_index (first_word, block_id) VALUES (?, ?)');
    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');

    db.exec('BEGIN');
    for (let blockId = 0; blockId < blockCount; blockId += 1) {
      const start = blockId * definitionsBlockSize;
      const end = Math.min(start + definitionsBlockSize, wordCount);
      const blockSlots: DefinitionBlockSlot[] = new Array(end - start);

      for (let slotIndex = 0; slotIndex < end - start; slotIndex += 1) {
        const word = sortedWords[start + slotIndex]!;
        const slot = corpus.slots.get(word)!;
        blockSlots[slotIndex] = [word, slot.e, slot.l, slot.s ?? []] as const;
      }

      insertBlockIndex.run(sortedWords[start]!, blockId);
      const payloadDeflate = deflateRawSync(Buffer.from(JSON.stringify(blockSlots), 'utf8'), { level: deflateLevel });
      contentHasher.update(payloadDeflate);
      insertBlock.run(blockId, payloadDeflate);
    }

    const contentSha256 = contentHasher.digest('hex');
    const metaRows: readonly [string, string][] = [
      ['schema_version', '3'],
      ['corpus', CORPUS],
      ['ref', ECDICT_REF],
      ['ranking_policy', SUGGESTION_RANKING_POLICY],
      ['entry_count', String(corpus.entryCount)],
      ['word_count', String(wordCount)],
      ['block_size', String(definitionsBlockSize)],
      ['block_count', String(blockCount)],
      ['content_sha256', contentSha256],
    ];
    for (const [key, value] of metaRows) {
      insertMeta.run(key, value);
    }
    db.exec('COMMIT');
    db.exec('VACUUM');

    // Close DB cleanly before hashing definitions.sqlite3
    db.close();

    // 4. Write LICENSE.txt & manifest.json
    const licensePath = resolve(outputDirectory, 'LICENSE.txt');
    const licenseBytes = Buffer.from(licenseText, 'utf8');
    await writeFile(licensePath, licenseBytes);

    const sqliteBytes = await readFile(sqlitePath);

    const manifest: DictionaryV3Manifest = {
      format: 3,
      version: 'ecdict-v3',
      schema: 'hybrid-sqlite-frontcoding-v3',
      source: 'ECDICT',
      ref: ECDICT_REF,
      corpus: CORPUS,
      sourceSha256: EXPANDED_CSV_SHA256,
      sourceArchiveSha256: ARCHIVE_SHA256,
      fallbackSha256: CSV_SHA256,
      entryCount: corpus.entryCount,
      primaryEntryCount: corpus.primaryEntryCount,
      fallbackEntryCount: corpus.fallbackEntryCount,
      wordCount,
      spell: {
        magic: SPELL_LEXICON_MAGIC,
        blockSize: spellBlockSize,
        baseWordCount: baseWords.length,
        expandedWordCount: expandedWords.length,
        spellingWordCount: corpus.spellingWords.size,
        rankingPolicy: SUGGESTION_RANKING_POLICY,
      },
      definitions: {
        schemaVersion: 3,
        blockSize: definitionsBlockSize,
        blockCount,
        contentSha256,
      },
      files: {
        'spell-lexicon.bin.gz': { bytes: spellGzip.byteLength, sha256: sha256Hex(spellGzip) },
        'definitions.sqlite3': { bytes: sqliteBytes.byteLength, sha256: sha256Hex(sqliteBytes) },
        'LICENSE.txt': { bytes: licenseBytes.byteLength, sha256: sha256Hex(licenseBytes) },
      },
    };

    await writeFile(resolve(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

export async function buildDictionaryV3(
  csvPath: string,
  outputDirectory: string,
  licenseText: string,
  options: BuildDictionaryV3Options = {},
): Promise<DictionaryV3Manifest> {
  const corpus = await parseDictionaryCorpus(csvPath, options.fallbackCsvPath);
  return buildDictionaryV3FromCorpus(corpus, outputDirectory, licenseText, options);
}

async function verifiedInput(name: string, expectedSha256: string): Promise<string> {
  const cache = resolve(ROOT, '.cache/dictionary', ECDICT_REF, name);
  const sourceCache = resolve(ROOT, 'docs/references/projects/skywind3000-ecdict', name);
  let bytes: Buffer;
  try {
    bytes = await readFile(cache);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      bytes = await readFile(sourceCache);
    } catch (sourceError: unknown) {
      if ((sourceError as NodeJS.ErrnoException).code !== 'ENOENT') throw sourceError;
      console.log(`Downloading pinned ECDICT ${name}`);
      const response = await fetch(`https://raw.githubusercontent.com/skywind3000/ECDICT/${ECDICT_REF}/${name}`, {
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`ECDICT download failed (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer());
    }
  }
  if (sha256Hex(bytes) !== expectedSha256) throw new Error(`ECDICT ${name} checksum mismatch`);
  await mkdir(dirname(cache), { recursive: true });
  await writeFile(cache, bytes);
  return cache;
}

export async function resolvePinnedDictionaryInputs(): Promise<{
  readonly csvPath: string;
  readonly fallbackCsvPath: string;
  readonly licensePath: string;
}> {
  const archive = await verifiedInput('stardict.7z', ARCHIVE_SHA256);
  const csvPath = await extractDictionaryArchive(archive, resolve(dirname(archive), 'stardict.csv'), {
    archiveSha256: ARCHIVE_SHA256,
    csvSha256: EXPANDED_CSV_SHA256,
  });
  const fallbackCsvPath = await verifiedInput('ecdict.csv', CSV_SHA256);
  const licensePath = await verifiedInput('LICENSE', LICENSE_SHA256);
  return { csvPath, fallbackCsvPath, licensePath };
}

async function isPreparedV3Valid(
  destination: string,
  spellBlockSize: number,
  definitionsBlockSize: number,
): Promise<DictionaryV3Manifest | null> {
  try {
    const manifest = JSON.parse(await readFile(resolve(destination, 'manifest.json'), 'utf8')) as DictionaryV3Manifest;
    if (
      !manifest || typeof manifest !== 'object'
      || manifest.format !== 3
      || manifest.version !== 'ecdict-v3'
      || manifest.schema !== 'hybrid-sqlite-frontcoding-v3'
      || manifest.corpus !== CORPUS
      || manifest.ref !== ECDICT_REF
      || manifest.sourceSha256 !== EXPANDED_CSV_SHA256
      || manifest.sourceArchiveSha256 !== ARCHIVE_SHA256
      || manifest.fallbackSha256 !== CSV_SHA256
      || manifest.entryCount !== EXPECTED_TOTAL_ENTRY_COUNT
      || manifest.primaryEntryCount !== EXPECTED_PRIMARY_ENTRY_COUNT
      || manifest.fallbackEntryCount !== EXPECTED_FALLBACK_ENTRY_COUNT
      || manifest.spell?.magic !== SPELL_LEXICON_MAGIC
      || manifest.spell?.blockSize !== spellBlockSize
      || manifest.spell?.rankingPolicy !== SUGGESTION_RANKING_POLICY
      || manifest.definitions?.schemaVersion !== 3
      || manifest.definitions?.blockSize !== definitionsBlockSize
      || !manifest.files
    ) {
      return null;
    }
    for (const name of ['spell-lexicon.bin.gz', 'definitions.sqlite3', 'LICENSE.txt'] as const) {
      const expected = manifest.files[name];
      if (!expected || typeof expected.bytes !== 'number' || typeof expected.sha256 !== 'string') return null;
      const bytes = await readFile(resolve(destination, name));
      if (bytes.byteLength !== expected.bytes || sha256Hex(bytes) !== expected.sha256) return null;
    }
    if (manifest.files['LICENSE.txt'].sha256 !== LICENSE_SHA256) return null;
    return manifest;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function prepareDictionaryV3(options: PrepareDictionaryV3Options = {}): Promise<DictionaryV3Manifest> {
  const destination = resolve(options.destination ?? resolve(ROOT, 'apps/web/public/dictionary/ecdict-v3'));
  const spellBlockSize = options.spellBlockSize ?? DEFAULT_SPELL_BLOCK_SIZE;
  const definitionsBlockSize = options.definitionsBlockSize ?? DEFAULT_DEFINITIONS_BLOCK_SIZE;

  if (!options.force) {
    const existing = await isPreparedV3Valid(destination, spellBlockSize, definitionsBlockSize);
    if (existing) {
      console.log(`Reusing verified ecdict-v3 at ${destination}`);
      return existing;
    }
  }

  const { csvPath, fallbackCsvPath, licensePath } = await resolvePinnedDictionaryInputs();
  const licenseText = await readFile(licensePath, 'utf8');
  const temporary = `${destination}.preparing-${process.pid}`;
  try {
    const started = performance.now();
    const manifest = await buildDictionaryV3(csvPath, temporary, licenseText, {
      fallbackCsvPath,
      spellBlockSize,
      definitionsBlockSize,
    });
    if (
      manifest.primaryEntryCount !== EXPECTED_PRIMARY_ENTRY_COUNT
      || manifest.fallbackEntryCount !== EXPECTED_FALLBACK_ENTRY_COUNT
      || manifest.entryCount !== EXPECTED_TOTAL_ENTRY_COUNT
    ) {
      throw new Error('ECDICT entry count mismatch');
    }
    await rm(destination, { recursive: true, force: true });
    await rename(temporary, destination);
    const totalMiB = (
      manifest.files['spell-lexicon.bin.gz'].bytes
      + manifest.files['definitions.sqlite3'].bytes
      + manifest.files['LICENSE.txt'].bytes
    ) / (1024 * 1024);
    console.log(
      `Prepared ecdict-v3 in ${((performance.now() - started) / 1000).toFixed(1)}s: `
      + `${manifest.entryCount} entries, ${manifest.wordCount} words, `
      + `spell=${manifest.spell.baseWordCount} base + ${manifest.spell.expandedWordCount} expanded `
      + `(B=${manifest.spell.blockSize}, ${(manifest.files['spell-lexicon.bin.gz'].bytes / (1024 * 1024)).toFixed(2)} MiB), `
      + `sqlite=${(manifest.files['definitions.sqlite3'].bytes / (1024 * 1024)).toFixed(2)} MiB `
      + `(N=${manifest.definitions.blockSize}, ${manifest.definitions.blockCount} blocks), `
      + `total=${totalMiB.toFixed(2)} MiB`,
    );
    return manifest;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let destination: string | undefined;
  let spellBlockSize: number | undefined;
  let definitionsBlockSize: number | undefined;
  let force = false;

  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === '--out' && process.argv[i + 1]) destination = process.argv[++i];
    else if (arg === '--spell-block-size' && process.argv[i + 1]) spellBlockSize = Number(process.argv[++i]);
    else if (arg === '--def-block-size' && process.argv[i + 1]) definitionsBlockSize = Number(process.argv[++i]);
    else if (arg === '--force') force = true;
    else throw new Error(`DICTIONARY_V3_PREPARE_ARGUMENT_INVALID: ${arg}`);
  }

  try {
    await prepareDictionaryV3({
      ...(destination === undefined ? {} : { destination }),
      ...(spellBlockSize === undefined ? {} : { spellBlockSize }),
      ...(definitionsBlockSize === undefined ? {} : { definitionsBlockSize }),
      force,
    });
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
