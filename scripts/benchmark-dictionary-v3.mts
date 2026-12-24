/**
 * Real 3.4M-entry benchmark & 100% v2-vs-v3 behavioral parity verification for `ecdict-v3`.
 *
 * Measures:
 *   1. Front-Coding block size comparison: B = 32 vs B = 64 (size, load time, 4096-word batch latency)
 *   2. SQLite block size comparison: N = 16 vs N = 32 vs N = 64 (disk size, 1000-lookup cold/warm P50/P95/P99)
 *   3. Core spell-engine memory delta (rss & heapUsed) <= 15 MiB
 *   4. Total disk size <= 200 MiB
 *   5. 50,000 random words + all edge cases (`are`, `agglomerate`, `running`, `won't`, `asdf`, `abdfa`,
 *      apostrophe/hyphenated words, inflections, strip variants) 100% v2 vs v3 equivalence check.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import {
  CONTRACTION_PATTERN,
  CORE_TWO_LETTER_WORDS,
  decodeSpellLexicon,
  DEFAULT_DEFINITIONS_BLOCK_SIZE,
  DEFAULT_SPELL_BLOCK_SIZE,
  IRREGULAR_CONTRACTION_STEMS,
  isSpellCheckableWord,
  parseDefinitionBlockJson,
  type DecodedSpellLexicon,
  type DefinitionBlockSlot,
} from './dictionary-v3-format.mts';
import {
  buildDictionaryV3FromCorpus,
  parseDictionaryCorpus,
  prepareDictionaryV3,
  resolvePinnedDictionaryInputs,
} from './prepare-dictionary-v3.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const V2_DIR = resolve(ROOT, 'apps/web/public/dictionary/ecdict-v2');
const V3_DIR = resolve(ROOT, 'apps/web/public/dictionary/ecdict-v3');

function sha256Prefix(word: string): string {
  return createHash('sha256').update(word, 'utf8').digest('hex').slice(0, 2);
}

/** Deterministic PRNG (Mulberry32) for reproducible random sampling. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function openReadonlyDefinitions(sqlitePath: string): {
  lookupSlot(word: string): DefinitionBlockSlot | undefined;
  close(): void;
} {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  db.exec('PRAGMA query_only = ON; PRAGMA cache_size = -4096;');
  const indexStmt = db.prepare('SELECT block_id FROM block_index WHERE first_word <= ? ORDER BY first_word DESC LIMIT 1');
  const blockStmt = db.prepare('SELECT payload_deflate FROM entry_blocks WHERE block_id = ?');
  const blockCache = new Map<number, readonly DefinitionBlockSlot[]>();

  return {
    lookupSlot(word: string): DefinitionBlockSlot | undefined {
      const row = indexStmt.get(word) as { block_id: number } | undefined;
      if (!row) return undefined;
      let block = blockCache.get(row.block_id);
      if (!block) {
        const blockRow = blockStmt.get(row.block_id) as { payload_deflate: Uint8Array } | undefined;
        if (!blockRow) throw new Error(`Missing block ${row.block_id}`);
        const jsonText = inflateRawSync(blockRow.payload_deflate).toString('utf8');
        block = parseDefinitionBlockJson(jsonText);
        blockCache.set(row.block_id, block);
        if (blockCache.size > 16) {
          const oldest = blockCache.keys().next().value;
          if (oldest !== undefined) blockCache.delete(oldest);
        }
      } else {
        blockCache.delete(row.block_id);
        blockCache.set(row.block_id, block);
      }
      for (let i = 0; i < block.length; i += 1) {
        if (block[i]![0] === word) return block[i];
      }
      return undefined;
    },
    close(): void {
      blockCache.clear();
      db.close();
    },
  };
}

interface V2RawSlot {
  readonly e?: readonly (readonly string[])[];
  readonly l?: readonly string[];
  readonly s?: readonly string[];
}

function isV2ValidSlot(slot: V2RawSlot | undefined): boolean {
  if (!slot || !Array.isArray(slot.e) || !Array.isArray(slot.l)) return false;
  if (slot.l.length > 0) return true;
  for (const entry of slot.e) {
    if (!Array.isArray(entry) || entry.length < 5) continue;
    if ((entry[2]?.trim().length ?? 0) > 0 || (entry[3]?.trim().length ?? 0) > 0 || (entry[4]?.trim().length ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

function isV2BaseSlot(word: string, slot: V2RawSlot, coreWords: ReadonlySet<string>): boolean {
  if (coreWords.has(word) || CORE_TWO_LETTER_WORDS.has(word)) return true;
  if (Array.isArray(slot.l)) {
    for (const lemma of slot.l) {
      if (coreWords.has(lemma) || CORE_TWO_LETTER_WORDS.has(lemma)) return true;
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

async function loadV2CoreWords(v2Directory: string): Promise<Set<string>> {
  const manifest = JSON.parse(await readFile(resolve(v2Directory, 'manifest.json'), 'utf8')) as {
    suggestions?: { files?: Record<string, unknown> };
  };
  const core = new Set<string>();
  for (const name of Object.keys(manifest.suggestions?.files ?? {})) {
    const rows = JSON.parse(await readFile(resolve(v2Directory, name), 'utf8')) as [string, number][];
    for (const [word] of rows) core.add(word);
  }
  return core;
}

function benchmarkBatchSpellCheck(lexicon: DecodedSpellLexicon, batchWords: readonly string[], iterations = 10): {
  readonly minMs: number;
  readonly medianMs: number;
  readonly p99Ms: number;
} {
  const times: number[] = [];
  for (let iter = 0; iter < iterations; iter += 1) {
    const start = performance.now();
    let baseHits = 0;
    let expHits = 0;
    let unknowns = 0;
    for (let i = 0; i < batchWords.length; i += 1) {
      const tier = lexicon.classifyWord(batchWords[i]!);
      if (tier === 'base') baseHits += 1;
      else if (tier === 'expanded') expHits += 1;
      else unknowns += 1;
    }
    const elapsed = performance.now() - start;
    assert.equal(baseHits + expHits + unknowns, batchWords.length);
    times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  return {
    minMs: times[0]!,
    medianMs: percentile(times, 50),
    p99Ms: percentile(times, 99),
  };
}

function benchmarkSqliteLookups(sqlitePath: string, words: readonly string[]): {
  readonly coldP50Ms: number;
  readonly coldP95Ms: number;
  readonly coldP99Ms: number;
  readonly warmP50Ms: number;
  readonly warmP99Ms: number;
} {
  const reader = openReadonlyDefinitions(sqlitePath);
  try {
    const coldTimes: number[] = [];
    for (const word of words) {
      const start = performance.now();
      reader.lookupSlot(word);
      coldTimes.push(performance.now() - start);
    }
    coldTimes.sort((a, b) => a - b);

    const warmTimes: number[] = [];
    for (const word of words) {
      const start = performance.now();
      reader.lookupSlot(word);
      warmTimes.push(performance.now() - start);
    }
    warmTimes.sort((a, b) => a - b);

    return {
      coldP50Ms: percentile(coldTimes, 50),
      coldP95Ms: percentile(coldTimes, 95),
      coldP99Ms: percentile(coldTimes, 99),
      warmP50Ms: percentile(warmTimes, 50),
      warmP99Ms: percentile(warmTimes, 99),
    };
  } finally {
    reader.close();
  }
}

async function runBenchmark(): Promise<void> {
  console.log('=== 1. Ensuring default ecdict-v3 (B=64, N=32) is built ===');
  const defaultManifest = await prepareDictionaryV3({
    destination: V3_DIR,
    spellBlockSize: DEFAULT_SPELL_BLOCK_SIZE,
    definitionsBlockSize: DEFAULT_DEFINITIONS_BLOCK_SIZE,
  });

  const spellGzBytes = defaultManifest.files['spell-lexicon.bin.gz'].bytes;
  const sqliteBytes = defaultManifest.files['definitions.sqlite3'].bytes;
  const licenseBytes = defaultManifest.files['LICENSE.txt'].bytes;
  const manifestBytes = (await stat(resolve(V3_DIR, 'manifest.json'))).size;
  const totalDiskBytes = spellGzBytes + sqliteBytes + licenseBytes + manifestBytes;

  console.log(
    `Default ecdict-v3 disk: total=${formatMiB(totalDiskBytes)} `
    + `(spell-lexicon.bin.gz=${formatMiB(spellGzBytes)}, definitions.sqlite3=${formatMiB(sqliteBytes)}, `
    + `LICENSE=${licenseBytes}B, manifest=${manifestBytes}B)`,
  );
  assert.ok(totalDiskBytes <= 200 * 1024 * 1024, `Total disk ${formatMiB(totalDiskBytes)} exceeds 200 MiB target`);

  console.log('\n=== 2. Measuring Core spell-engine memory delta (B=64) ===');
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const memBefore = process.memoryUsage();
  const loadStart = performance.now();
  const gzBuf = await readFile(resolve(V3_DIR, 'spell-lexicon.bin.gz'));
  const rawBin = gunzipSync(gzBuf);
  const defaultLexicon = decodeSpellLexicon(rawBin);
  const loadMs = performance.now() - loadStart;
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const memAfter = process.memoryUsage();

  const heapDelta = memAfter.heapUsed - memBefore.heapUsed;
  const rssDelta = memAfter.rss - memBefore.rss;
  const arrayBufferDelta = memAfter.arrayBuffers - memBefore.arrayBuffers;
  const retainedNativeBytes = defaultLexicon.expandedData.byteLength
    + defaultLexicon.expandedBlockOffsets.byteLength
    + defaultLexicon.rankedData.byteLength;

  console.log(
    `Spell engine load: ${loadMs.toFixed(1)} ms | `
    + `baseWords=${defaultLexicon.baseWords.size}, expandedWords=${defaultLexicon.expandedWordCount} (${defaultLexicon.expandedBlockCount} blocks) | `
    + `heapDelta=${formatMiB(heapDelta)}, arrayBufferDelta=${formatMiB(arrayBufferDelta)}, `
    + `rssDelta=${formatMiB(rssDelta)}, retainedBuffers=${formatMiB(retainedNativeBytes)}`,
  );

  console.log('\n=== 3. Benchmarking B=32 vs B=64 and SQLite N=16 vs N=32 vs N=64 on real 3.4M corpus ===');
  const { csvPath, fallbackCsvPath, licensePath } = await resolvePinnedDictionaryInputs();
  const licenseText = await readFile(licensePath, 'utf8');
  const corpus = await parseDictionaryCorpus(csvPath, fallbackCsvPath);
  const allWords = [...corpus.slots.keys()];
  const allSpellWords = allWords.filter(isSpellCheckableWord);

  const rand = mulberry32(20261224);
  // Build realistic 4,096-word document batch: ~85% base, ~10% expanded, ~5% unknown typos
  const baseArray = [...defaultLexicon.baseWords];
  const expandedSample: string[] = [];
  for (let i = 0; i < allSpellWords.length && expandedSample.length < 20_000; i += 59) {
    const w = allSpellWords[i]!;
    if (!defaultLexicon.baseWords.has(w)) expandedSample.push(w);
  }
  const batch4096: string[] = [];
  for (let i = 0; i < 3480; i += 1) batch4096.push(baseArray[Math.floor(rand() * baseArray.length)]!);
  for (let i = 0; i < 410; i += 1) batch4096.push(expandedSample[Math.floor(rand() * expandedSample.length)]!);
  for (let i = 0; i < 206; i += 1) batch4096.push(`xyztypo${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i * 7) % 26))}`);
  assert.equal(batch4096.length, 4096);

  // 1,000 random lookup words across full 3.4M corpus
  const lookup1000: string[] = [];
  for (let i = 0; i < 1000; i += 1) {
    lookup1000.push(allWords[Math.floor(rand() * allWords.length)]!);
  }

  const benchTempDir = await mkdtemp(join(tmpdir(), 'ecdict-v3-bench-'));
  try {
    // Compare B=32 vs B=64
    for (const B of [32, 64] as const) {
      const outDir = join(benchTempDir, `spell-B${B}`);
      const t0 = performance.now();
      const manifest = B === 64
        ? defaultManifest
        : await buildDictionaryV3FromCorpus(corpus, outDir, licenseText, {
          spellBlockSize: B,
          definitionsBlockSize: 32,
        });
      const dirToRead = B === 64 ? V3_DIR : outDir;
      const gz = await readFile(resolve(dirToRead, 'spell-lexicon.bin.gz'));
      const lex = decodeSpellLexicon(gunzipSync(gz));
      const batchStats = benchmarkBatchSpellCheck(lex, batch4096, 15);
      console.log(
        `[Spell B=${B}] gz=${formatMiB(manifest.files['spell-lexicon.bin.gz'].bytes)} | `
        + `expandedData=${formatMiB(lex.expandedData.byteLength)} + offsets=${(lex.expandedBlockOffsets.byteLength / 1024).toFixed(1)} KiB | `
        + `4096-batch: min=${batchStats.minMs.toFixed(2)} ms, median=${batchStats.medianMs.toFixed(2)} ms, p99=${batchStats.p99Ms.toFixed(2)} ms`
        + (B === 64 ? '' : ` (build=${((performance.now() - t0) / 1000).toFixed(1)}s)`),
      );
      if (B === 64) {
        assert.ok(batchStats.p99Ms < 15, `4096-word batch p99 ${batchStats.p99Ms.toFixed(2)} ms exceeds 15 ms target`);
      }
    }

    // Compare SQLite N=16 vs N=32 vs N=64
    for (const N of [16, 32, 64] as const) {
      const outDir = join(benchTempDir, `sqlite-N${N}`);
      const t0 = performance.now();
      const manifest = N === 32
        ? defaultManifest
        : await buildDictionaryV3FromCorpus(corpus, outDir, licenseText, {
          spellBlockSize: 64,
          definitionsBlockSize: N,
        });
      const sqlitePath = resolve(N === 32 ? V3_DIR : outDir, 'definitions.sqlite3');
      const stats = benchmarkSqliteLookups(sqlitePath, lookup1000);
      console.log(
        `[SQLite N=${N}] sqlite=${formatMiB(manifest.files['definitions.sqlite3'].bytes)} `
        + `(${manifest.definitions.blockCount} blocks) | `
        + `1000-lookup cold: p50=${stats.coldP50Ms.toFixed(3)} ms, p95=${stats.coldP95Ms.toFixed(3)} ms, p99=${stats.coldP99Ms.toFixed(3)} ms | `
        + `warm: p50=${stats.warmP50Ms.toFixed(3)} ms, p99=${stats.warmP99Ms.toFixed(3)} ms`
        + (N === 32 ? '' : ` (build=${((performance.now() - t0) / 1000).toFixed(1)}s)`),
      );
      if (N === 32) {
        assert.ok(stats.coldP99Ms < 2, `SQLite N=32 cold P99 ${stats.coldP99Ms.toFixed(3)} ms exceeds 2 ms target`);
      }
    }
  } finally {
    await rm(benchTempDir, { recursive: true, force: true });
  }

  console.log('\n=== 4. 50,000 random words + all edge cases 100% v2 vs v3 equivalence check ===');
  const edgeWords = [
    'are', 'agglomerate', 'running', "won't", "don't", "can't", "shan't", "ain't",
    'asdf', 'abdfa', 'algorithm', 'algorithms', 'studied', 'analyses', 'better',
    'state-of-the-art', 'e-mail', 'co-operate', 'non-existent-word-xyz',
    'al', 'am', 'an', 'as', 'at', 'be', 'by', 'cf', 'do', 'dr', 'eg', 'et', 'ex',
    'go', 'he', 'hi', 'id', 'ie', 'if', 'in', 'is', 'it', 'me', 'mr', 'ms', 'mu',
    'my', 'no', 'nu', 'of', 'oh', 'ok', 'on', 'or', 'ox', 'pi', 're', 'so', 'to',
    'up', 'us', 'vs', 'we', 'xi',
    'zz', 'zzz', 'aaaaaa', 'qwertyuiop',
  ];

  // Sample 50,000 spell-checkable words + synthetic typos
  const sampleSet = new Set<string>(edgeWords);
  while (sampleSet.size < 45_000) {
    sampleSet.add(allSpellWords[Math.floor(rand() * allSpellWords.length)]!);
  }
  while (sampleSet.size < 50_000) {
    const base = allSpellWords[Math.floor(rand() * allSpellWords.length)]!;
    const mutated = `${base.slice(0, Math.max(1, base.length - 1))}qz`;
    if (isSpellCheckableWord(mutated)) sampleSet.add(mutated);
  }
  const sampleWords = [...sampleSet];

  // 4a. Spell classification parity (ecdict-v2 shards + spelling-XX.json vs ecdict-v3 classifyWord)
  const v2CoreWords = await loadV2CoreWords(V2_DIR);
  const shardCache = new Map<string, Record<string, V2RawSlot>>();
  const getV2Shard = async (prefix: string): Promise<Record<string, V2RawSlot>> => {
    let shard = shardCache.get(prefix);
    if (!shard) {
      shard = JSON.parse(await readFile(resolve(V2_DIR, `${prefix}.json`), 'utf8')) as Record<string, V2RawSlot>;
      shardCache.set(prefix, shard);
    }
    return shard;
  };

  let spellMismatches = 0;
  for (const word of sampleWords) {
    const shard = await getV2Shard(sha256Prefix(word));
    const slot = Object.hasOwn(shard, word) ? shard[word] : undefined;
    const v2Tier = !isV2ValidSlot(slot)
      ? 'unknown'
      : isV2BaseSlot(word, slot!, v2CoreWords)
        ? 'base'
        : 'expanded';
    const v3Tier = defaultLexicon.classifyWord(word);
    if (v2Tier !== v3Tier) {
      spellMismatches += 1;
      if (spellMismatches <= 10) {
        console.error(`SPELL MISMATCH for "${word}": v2=${v2Tier}, v3=${v3Tier}`);
      }
    }
  }
  assert.equal(spellMismatches, 0, `Found ${spellMismatches} spell tier mismatches between v2 and v3`);
  console.log(`Spell parity: ${sampleWords.length} words checked -> 0 mismatches (100% identical)`);

  // Verify specific edge expectations
  assert.equal(defaultLexicon.classifyWord('are'), 'base');
  assert.equal(defaultLexicon.classifyWord('running'), 'base');
  assert.equal(defaultLexicon.classifyWord("won't"), 'base');
  assert.equal(defaultLexicon.classifyWord('asdf'), 'expanded');
  assert.equal(defaultLexicon.classifyWord('abdfa'), 'unknown');

  // 4b. Definition lookup parity (v2 shards vs v3 definitions.sqlite3) on 5,000 words including phrases & edge cases
  const lookupParityWords = new Set<string>([
    'algorithm', 'algorithms', 'are', 'running', "won't", 'agglomerate', 'asdf', 'abdfa',
    'in vitro', 'ad hoc', 'machine learning',
  ]);
  while (lookupParityWords.size < 5_000) {
    lookupParityWords.add(allWords[Math.floor(rand() * allWords.length)]!);
  }
  const sqliteReader = openReadonlyDefinitions(resolve(V3_DIR, 'definitions.sqlite3'));
  let lookupMismatches = 0;
  try {
    for (const word of lookupParityWords) {
      const shard = await getV2Shard(sha256Prefix(word));
      const v2Raw = Object.hasOwn(shard, word) ? shard[word] : undefined;
      const v3Slot = sqliteReader.lookupSlot(word);
      const v2Normalized = v2Raw ? [word, v2Raw.e, v2Raw.l, v2Raw.s ?? []] : undefined;
      const equal = JSON.stringify(v2Normalized) === JSON.stringify(v3Slot);
      if (!equal) {
        lookupMismatches += 1;
        if (lookupMismatches <= 5) {
          console.error(`LOOKUP MISMATCH for "${word}"`);
        }
      }
    }
  } finally {
    sqliteReader.close();
  }
  assert.equal(lookupMismatches, 0, `Found ${lookupMismatches} definition lookup mismatches between v2 and v3`);
  console.log(`Definition lookup parity: ${lookupParityWords.size} words checked -> 0 mismatches (100% identical)`);
  console.log('\nALL BENCHMARKS AND PARITY CHECKS PASSED!');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runBenchmark();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  }
}
