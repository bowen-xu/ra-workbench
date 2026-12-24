import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {deflateRawSync, gzipSync} from 'node:zlib';
import {
  decodeDictionaryV3Manifest,
  DictionaryV3Engine,
  SPELL_LEXICON_FORMAT_VERSION,
  SPELL_LEXICON_HEADER_BYTES,
  SPELL_LEXICON_MAGIC,
  verifyDictionaryV3SqliteMeta,
  type DefinitionBlockSlot,
  type DictionaryV3Manifest,
  type RankedWordEntry,
  type RawEntryTuple,
} from './dictionary-v3.mts';
import {
  checkDictionaryWords,
  closeDictionaryV3Handle,
  lookupDictionaryWord,
  suggestDictionaryWord,
  type ImmutableDictionaryAssets,
} from './dictionary.mts';
import {
  DictionaryDownloadStatusSerde,
  DictionaryManager,
  DICTIONARY_STATUS_EVENT,
  type DictionaryDownloadStatus,
} from './dictionary-manager.mts';
import {dispatchCoreCommand} from './app/command-dispatch.mts';
import type {CommandContext} from './app/command-context.mts';
import {NodeApplicationHandle} from './runtime/app-handle.mts';
import {RuntimeEvents} from './runtime-events.mts';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const utf8 = (value: string): Uint8Array => Buffer.from(value, 'utf8');
const sha256 = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');

function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length, 255);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function encodeVarint(value: number, out: number[]): void {
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
}

function encodeTestSpellLexicon(input: {
  readonly baseWords: readonly string[];
  readonly expandedWords: readonly string[];
  readonly rankedCoreWords: ReadonlyMap<number, readonly RankedWordEntry[]>;
  readonly blockSize?: number;
}): Uint8Array {
  const blockSize = input.blockSize ?? 4;
  const baseWords = [...new Set(input.baseWords)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const expandedWords = [...new Set(input.expandedWords)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const baseBytes: number[] = [];
  let prevBase = '';
  for (let i = 0; i < baseWords.length; i += 1) {
    const word = baseWords[i]!;
    const prefixLen = i === 0 ? 0 : commonPrefixLength(prevBase, word);
    baseBytes.push(prefixLen, word.length - prefixLen);
    for (let j = prefixLen; j < word.length; j += 1) baseBytes.push(word.charCodeAt(j));
    prevBase = word;
  }

  const expandedBytes: number[] = [];
  const expandedBlockCount = expandedWords.length === 0 ? 0 : Math.ceil(expandedWords.length / blockSize);
  for (let b = 0; b < expandedBlockCount; b += 1) {
    const start = b * blockSize;
    const end = Math.min(start + blockSize, expandedWords.length);
    const first = expandedWords[start]!;
    expandedBytes.push(first.length);
    for (let j = 0; j < first.length; j += 1) expandedBytes.push(first.charCodeAt(j));
    let prev = first;
    for (let i = start + 1; i < end; i += 1) {
      const word = expandedWords[i]!;
      const prefixLen = commonPrefixLength(prev, word);
      expandedBytes.push(prefixLen, word.length - prefixLen);
      for (let j = prefixLen; j < word.length; j += 1) expandedBytes.push(word.charCodeAt(j));
      prev = word;
    }
  }

  const buckets: {readonly len: number; readonly count: number; readonly payload: Uint8Array}[] = [];
  let rankedTotalBytes = 0;
  for (const len of [...input.rankedCoreWords.keys()].sort((a, b) => a - b)) {
    const entries = [...(input.rankedCoreWords.get(len) ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (entries.length === 0) continue;
    const buf: number[] = [];
    let prev = '';
    for (let i = 0; i < entries.length; i += 1) {
      const [word, rank] = entries[i]!;
      const prefixLen = i === 0 ? 0 : commonPrefixLength(prev, word);
      buf.push(prefixLen);
      for (let j = prefixLen; j < len; j += 1) buf.push(word.charCodeAt(j));
      encodeVarint(rank, buf);
      prev = word;
    }
    const payload = Uint8Array.from(buf);
    buckets.push({len, count: entries.length, payload});
    rankedTotalBytes += 9 + payload.byteLength;
  }

  const totalBytes = SPELL_LEXICON_HEADER_BYTES + baseBytes.length + expandedBytes.length + rankedTotalBytes;
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  for (let i = 0; i < SPELL_LEXICON_MAGIC.length; i += 1) output[i] = SPELL_LEXICON_MAGIC.charCodeAt(i);
  view.setUint32(8, SPELL_LEXICON_FORMAT_VERSION, true);
  view.setUint32(12, blockSize, true);
  view.setUint32(16, baseWords.length, true);
  view.setUint32(20, baseBytes.length, true);
  view.setUint32(24, expandedWords.length, true);
  view.setUint32(28, expandedBlockCount, true);
  view.setUint32(32, expandedBytes.length, true);
  view.setUint32(36, buckets.length, true);

  let cursor = SPELL_LEXICON_HEADER_BYTES;
  output.set(baseBytes, cursor);
  cursor += baseBytes.length;
  output.set(expandedBytes, cursor);
  cursor += expandedBytes.length;
  for (const bucket of buckets) {
    output[cursor++] = bucket.len;
    view.setUint32(cursor, bucket.count, true);
    cursor += 4;
    view.setUint32(cursor, bucket.payload.byteLength, true);
    cursor += 4;
    output.set(bucket.payload, cursor);
    cursor += bucket.payload.byteLength;
  }
  return output;
}

function buildUstarEntry(name: string, content: Buffer, typeflag = 0x30): Buffer {
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(header, 0);
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(`${content.byteLength.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.fill(0x20, 148, 156);
  header[156] = typeflag;
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  const remainder = content.byteLength % 512;
  const pad = remainder === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - remainder, 0);
  return Buffer.concat([header, content, pad]);
}

function packTarGz(entries: readonly {readonly name: string; readonly content: Buffer; readonly typeflag?: number}[]): Buffer {
  const chunks = entries.map(entry => buildUstarEntry(entry.name, entry.content, entry.typeflag ?? 0x30));
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

interface SyntheticV3Fixture {
  readonly directory: string;
  readonly manifest: DictionaryV3Manifest;
  readonly latestJson: string;
  readonly archiveBytes: Buffer;
}

async function buildSyntheticV3Directory(
  directory: string,
  spec: {
    readonly slots: Readonly<Record<string, {readonly e: readonly RawEntryTuple[]; readonly l: readonly string[]; readonly s?: readonly string[]}>>;
    readonly baseWords: readonly string[];
    readonly expandedWords: readonly string[];
    readonly spelling: readonly RankedWordEntry[];
    readonly defBlockSize?: number;
    readonly corruptBlockId?: number;
    readonly badSqliteMetaSchema?: string;
  },
): Promise<SyntheticV3Fixture> {
  await mkdir(directory, {recursive: true});
  const defBlockSize = spec.defBlockSize ?? 2;

  const rankedMap = new Map<number, RankedWordEntry[]>();
  for (const entry of spec.spelling) {
    const len = entry[0].length;
    const list = rankedMap.get(len) ?? [];
    list.push(entry);
    rankedMap.set(len, list);
  }

  const spellRaw = encodeTestSpellLexicon({
    baseWords: spec.baseWords,
    expandedWords: spec.expandedWords,
    rankedCoreWords: rankedMap,
    blockSize: 4,
  });
  const spellGzip = gzipSync(spellRaw);
  const spellPath = join(directory, 'spell-lexicon.bin.gz');
  await writeFile(spellPath, spellGzip);

  const sqlitePath = join(directory, 'definitions.sqlite3');
  const db = new DatabaseSync(sqlitePath);
  const contentHash = createHash('sha256');
  let blockCount = 0;
  const sortedWords = Object.keys(spec.slots).sort(compareUtf8);
  try {
    db.exec('PRAGMA page_size = 4096; PRAGMA journal_mode = OFF;');
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE block_index (first_word TEXT PRIMARY KEY, block_id INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE entry_blocks (block_id INTEGER PRIMARY KEY, payload_deflate BLOB NOT NULL);
    `);
    const insertBlock = db.prepare('INSERT INTO entry_blocks (block_id, payload_deflate) VALUES (?, ?)');
    const insertIndex = db.prepare('INSERT INTO block_index (first_word, block_id) VALUES (?, ?)');
    for (let offset = 0; offset < sortedWords.length; offset += defBlockSize) {
      const slice = sortedWords.slice(offset, offset + defBlockSize);
      const blockSlots: DefinitionBlockSlot[] = slice.map(word => {
        const slot = spec.slots[word]!;
        return [word, slot.e, slot.l, slot.s ?? []] as const;
      });
      const jsonText = JSON.stringify(blockSlots);
      contentHash.update(jsonText);
      const payload = spec.corruptBlockId === blockCount
        ? Buffer.from([0xff, 0xfe, 0x00, 0x01, 0xde, 0xad])
        : deflateRawSync(Buffer.from(jsonText, 'utf8'));
      insertBlock.run(blockCount, payload);
      insertIndex.run(slice[0]!, blockCount);
      blockCount += 1;
    }
    const contentSha256 = contentHash.digest('hex');
    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    const metaRows: readonly [string, string][] = [
      ['schema_version', spec.badSqliteMetaSchema ?? '3'],
      ['corpus', 'stardict-with-base-fallback-v1'],
      ['ref', 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b'],
      ['ranking_policy', 'freq-collins-oxford-exam-tag-v1'],
      ['entry_count', String(sortedWords.length)],
      ['word_count', String(sortedWords.length)],
      ['block_size', String(defBlockSize)],
      ['block_count', String(Math.max(1, blockCount))],
      ['content_sha256', contentSha256],
    ];
    for (const [k, v] of metaRows) insertMeta.run(k, v);
    db.exec('VACUUM;');
  } finally {
    db.close();
  }

  const sqliteBytes = await readFile(sqlitePath);
  const licenseBytes = Buffer.from('MIT License\nECDICT v3 test fixture\n', 'utf8');
  await writeFile(join(directory, 'LICENSE.txt'), licenseBytes);

  const metaMap = spec.badSqliteMetaSchema
    ? new Map<string, string>([['content_sha256', '0'.repeat(64)]])
    : verifyDictionaryV3SqliteMeta(sqlitePath);
  const contentSha256 = metaMap.get('content_sha256') ?? '0'.repeat(64);

  const manifest: DictionaryV3Manifest = {
    format: 3,
    version: 'ecdict-v3',
    schema: 'hybrid-sqlite-frontcoding-v3',
    source: 'ECDICT',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    corpus: 'stardict-with-base-fallback-v1',
    entryCount: sortedWords.length,
    wordCount: sortedWords.length,
    spell: {
      magic: 'RASPLV03',
      blockSize: 4,
      baseWordCount: spec.baseWords.length,
      expandedWordCount: spec.expandedWords.length,
      spellingWordCount: spec.spelling.length,
      rankingPolicy: 'freq-collins-oxford-exam-tag-v1',
    },
    definitions: {
      schemaVersion: 3,
      blockSize: defBlockSize,
      blockCount: Math.max(1, blockCount),
      contentSha256,
    },
    files: {
      'spell-lexicon.bin.gz': {bytes: spellGzip.byteLength, sha256: sha256(spellGzip)},
      'definitions.sqlite3': {bytes: sqliteBytes.byteLength, sha256: sha256(sqliteBytes)},
      'LICENSE.txt': {bytes: licenseBytes.byteLength, sha256: sha256(licenseBytes)},
    },
  };

  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  await writeFile(join(directory, 'manifest.json'), manifestBytes);

  const tarEntries = [
    {name: 'LICENSE.txt', content: licenseBytes},
    {name: 'definitions.sqlite3', content: sqliteBytes},
    {name: 'manifest.json', content: manifestBytes},
    {name: 'spell-lexicon.bin.gz', content: spellGzip},
  ];
  const archiveBytes = packTarGz(tarEntries);
  const uncompressedBytes = tarEntries.reduce((sum, entry) => sum + entry.content.byteLength, 0);
  const latestJson = JSON.stringify({
    schemaVersion: 1,
    version: 'ecdict-v3',
    corpus: 'stardict-with-base-fallback-v1',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    entryCount: sortedWords.length,
    fileCount: tarEntries.length,
    uncompressedBytes,
    archive: {
      path: 'ecdict-v3.tar.gz',
      sizeBytes: archiveBytes.byteLength,
      sha256: sha256(archiveBytes),
    },
  });

  return {directory, manifest, latestJson, archiveBytes};
}

function buildSyntheticV2Assets(
  words: Record<string, unknown>,
  spelling: readonly RankedWordEntry[],
): ImmutableDictionaryAssets {
  const filesMap = new Map<string, Uint8Array>();
  const shards = new Map<string, Record<string, unknown>>();
  for (const [word, slot] of Object.entries(words)) {
    const key = createHash('sha256').update(word).digest('hex').slice(0, 2);
    const shard = shards.get(key) ?? {};
    shard[word] = slot;
    shards.set(key, shard);
  }
  const files: Record<string, {bytes: number; sha256: string}> = {};
  for (const [key, shard] of shards) {
    const buf = utf8(JSON.stringify(shard));
    filesMap.set(`dictionary/ecdict-v2/${key}.json`, buf);
    files[key] = {bytes: buf.byteLength, sha256: sha256(buf)};
  }
  const spellingFiles: Record<string, {bytes: number; sha256: string}> = {};
  for (const len of new Set(spelling.map(([w]) => w.length))) {
    const name = `spelling-${String(len).padStart(2, '0')}.json`;
    const buf = utf8(JSON.stringify(spelling.filter(([w]) => w.length === len)));
    filesMap.set(`dictionary/ecdict-v2/${name}`, buf);
    spellingFiles[name] = {bytes: buf.byteLength, sha256: sha256(buf)};
  }
  const manifest = utf8(JSON.stringify({
    format: 1,
    sharding: 'sha256-prefix-2',
    schema: 'entry-tuples-v1',
    files,
    suggestions: {schema: 'strip-and-spelling-v1', files: spellingFiles},
  }));
  filesMap.set('dictionary/ecdict-v2/manifest.json', manifest);
  return {
    get(relativePath: string) {
      const data = filesMap.get(relativePath);
      return data ? {bytes: data} : null;
    },
  };
}

async function createTempDir(t: TestContext, label: string): Promise<string> {
  const parent = resolve('.tmp/stages-3/dictionary-v3');
  await mkdir(parent, {recursive: true});
  const dir = await mkdtemp(join(parent, `${label}-`));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function startFixtureServer(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{readonly baseUrl: string}> {
  const server = createServer(handler);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => {
    server.close(() => done());
    server.closeAllConnections();
  }));
  const port = (server.address() as AddressInfo).port;
  return {baseUrl: `http://127.0.0.1:${port}`};
}

function makeCommandContext(root: string, manager: DictionaryManager): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PORT');};
  const app = new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.16',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: join(root, 'data'),
      configuration: join(root, 'configuration'),
      cache: join(root, 'cache'),
      home: root,
      resources: join(root, 'resources'),
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
  app.manage('DictionaryManager', manager);
  return {
    application: app,
    webview: {
      resources: {entries: () => [][Symbol.iterator](), add: unavailable, get: unavailable, take: unavailable},
      windowResources: {entries: () => [][Symbol.iterator](), add: unavailable, get: unavailable, take: unavailable},
    },
    updates: {check: unavailable, emit: unavailable, restart: unavailable},
    dictionary: manager.assets,
    download: {downloadDirectory: unavailable},
    noteExport: {assetResolver: unavailable},
    confirmQuit: unavailable,
  };
}

async function waitForTerminalStatus(manager: DictionaryManager, timeoutMs = 15_000): Promise<DictionaryDownloadStatus> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await manager.getStatus();
    if (status.state === 'ready' || status.state === 'failed' || status.state === 'cancelled') {
      return status;
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 20));
  }
  throw new Error('TIMED_OUT_WAITING_FOR_DICTIONARY_STATUS');
}

test('DictionaryV3Engine enforces readonly SQLite isolation, creates no -wal/-shm, and rejects writes & corrupt blocks', async t => {
  const dir = await createTempDir(t, 'readonly-isolation');
  const v3Dir = join(dir, 'ecdict-v3');
  await buildSyntheticV3Directory(v3Dir, {
    slots: {
      algorithm: {e: [['algorithm', 'ˈælɡərɪðəm', 'n. 算法', 'a step-by-step procedure', 's:algorithms']], l: []},
      algorithms: {e: [], l: ['algorithm']},
      empirical: {e: [['empirical', '', 'adj. 经验的', '', '']], l: []},
    },
    baseWords: ['algorithm', 'algorithms', 'empirical'],
    expandedWords: ['asdf'],
    spelling: [['algorithm', 100], ['empirical', 200]],
  });

  const engine = DictionaryV3Engine.open(v3Dir);
  t.after(() => engine.close());

  // Pure in-memory spell classification does not even open SQLite.
  assert.equal(engine.classifyWord('algorithm'), 'base');
  assert.equal(engine.classifyWord('asdf'), 'expanded');
  assert.equal(engine.classifyWord('abdfa'), 'unknown');
  assert.equal(engine.isSqliteOpen, false);

  // Reading a definition opens readonly SQLite and returns exact slot.
  const slot = engine.readSlot('algorithm');
  assert.equal(engine.isSqliteOpen, true);
  assert.equal(slot?.entries[0]?.translation, 'n. 算法');

  // Verify zero -wal or -shm files were created.
  const entries = await readdir(v3Dir);
  assert.equal(entries.some(name => name.endsWith('-wal') || name.endsWith('-shm') || name.endsWith('-journal')), false);

  // Verify readonly + query_only=ON isolation rejects writes on definitions.sqlite3.
  const roDb = new DatabaseSync(join(v3Dir, 'definitions.sqlite3'), {readOnly: true});
  try {
    roDb.exec('PRAGMA query_only = ON;');
    assert.throws(() => roDb.exec("INSERT INTO meta (key, value) VALUES ('evil', '1')"));
    assert.throws(() => roDb.exec('CREATE TABLE should_fail (id INTEGER)'));
  } finally {
    roDb.close();
  }

  // Closing the engine synchronously releases the handle and rejects subsequent calls.
  engine.close();
  assert.equal(engine.isClosed, true);
  assert.equal(engine.isSqliteOpen, false);
  assert.throws(() => engine.readSlot('algorithm'), /CLOSED/);

  // Corrupt deflated block is rejected cleanly.
  const corruptDir = join(dir, 'corrupt-v3');
  await buildSyntheticV3Directory(corruptDir, {
    slots: {
      algorithm: {e: [['algorithm', '', 'n. 算法', '', '']], l: []},
      empirical: {e: [['empirical', '', 'adj. 经验的', '', '']], l: []},
    },
    baseWords: ['algorithm', 'empirical'],
    expandedWords: [],
    spelling: [['algorithm', 100]],
    corruptBlockId: 0,
  });
  const corruptEngine = DictionaryV3Engine.open(corruptDir);
  t.after(() => corruptEngine.close());
  assert.throws(() => corruptEngine.readSlot('algorithm'), /DICTIONARY_V3_BLOCK_INFLATE_FAILED/);
});

test('DictionaryManager closes v3 SQLite handle before delete -> immediate delete -> redownload/reopen works cleanly', async t => {
  const dir = await createTempDir(t, 'close-delete-redownload');
  const fixture = await buildSyntheticV3Directory(join(dir, 'source-v3'), {
    slots: {
      algorithm: {e: [['algorithm', 'ˈælɡərɪðəm', 'n. 算法', 'procedure for solving', 's:algorithms']], l: []},
      algorithms: {e: [], l: ['algorithm']},
      'end-to-end': {e: [['end-to-end', '', '端到端', '', '']], l: []},
      endtoend: {e: [], l: [], s: ['end-to-end']},
    },
    baseWords: ['algorithm', 'algorithms', 'end-to-end', 'will'],
    expandedWords: ['asdf', "won't"],
    spelling: [['algorithm', 100]],
  });

  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v3/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(fixture.latestJson);
    } else if (req.url === '/dictionary/ecdict-v3/ecdict-v3.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': fixture.archiveBytes.byteLength});
      res.end(fixture.archiveBytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  const events: DictionaryDownloadStatus[] = [];
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'appData', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v3/latest.json`,
    emit: (name, payload: JsonValue) => {
      if (name === DICTIONARY_STATUS_EVENT) {
        events.push(DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload)));
      }
    },
  });
  const ctx = makeCommandContext(dir, manager);

  // 1) Before install, lookup_dictionary_word rejects with missing-dictionary error.
  const notInstalledReply = await dispatchCoreCommand(ctx, 'req-0', 'lookup_dictionary_word', utf8('{"word":"algorithm"}'));
  assert.equal(notInstalledReply.ok, false);
  if (!notInstalledReply.ok && notInstalledReply.error.kind === 'declared') {
    assert.match(Buffer.from(notInstalledReply.error.bytes).toString('utf8'), /本地词库资源缺失/);
  }

  // 2) Download & install ecdict-v3.
  await dispatchCoreCommand(ctx, 'req-1', 'download_dictionary', utf8('{}'));
  const ready = await waitForTerminalStatus(manager);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.source, 'local');
  assert.equal(ready.installedVersion, 'ecdict-v3');
  assert.equal(ready.upgradeAvailable, false);
  assert.ok(ready.installedBytes > 0);

  // 3) Lookup word via Core IPC (opens readonly SQLite handle).
  const lookupReply = await dispatchCoreCommand(ctx, 'req-2', 'lookup_dictionary_word', utf8('{"word":"Algorithms"}'));
  assert.equal(lookupReply.ok, true);
  if (lookupReply.ok && lookupReply.result.kind === 'json') {
    const body = JSON.parse(Buffer.from(lookupReply.result.bytes).toString('utf8'));
    assert.equal(body.query, 'algorithms');
    assert.equal(body.entries.length, 1);
    assert.equal(body.entries[0].word, 'algorithm');
    assert.equal(body.entries[0].translation, 'n. 算法');
  }

  // 4) Immediately delete assets while SQLite handle was just used -> closes FD synchronously & deletes cleanly.
  const deleted = await manager.deleteAssets();
  assert.equal(deleted.state, 'not_installed');
  assert.equal(deleted.installedVersion, null);
  assert.equal(deleted.installedBytes, 0);
  assert.equal(existsSync(manager.v3DictionaryDirectory), false);
  await assert.rejects(() => lookupDictionaryWord(manager.assets, 'algorithm'), /本地词库资源缺失/);

  // 5) Immediately redownload & reopen -> lookup works again.
  await manager.startDownload();
  const redownloaded = await waitForTerminalStatus(manager);
  assert.equal(redownloaded.state, 'ready');
  assert.equal(redownloaded.installedVersion, 'ecdict-v3');
  const lookedUpAgain = await lookupDictionaryWord(manager.assets, 'algorithm');
  assert.equal(lookedUpAgain.entries[0]?.word, 'algorithm');

  closeDictionaryV3Handle(manager.assets);
  assert.ok(events.length > 0);
});

test('DictionaryManager exposes upgradeAvailable for legacy ecdict-v2, upgrades to ecdict-v3, and auto-cleans ecdict-v2', async t => {
  const dir = await createTempDir(t, 'upgrade-v2-to-v3');
  const rootDir = join(dir, 'appData', 'dictionary');

  // Seed legacy ecdict-v2 installation on disk.
  const v2Dir = join(rootDir, 'ecdict-v2');
  await mkdir(v2Dir, {recursive: true});
  const shardKey = createHash('sha256').update('algorithm').digest('hex').slice(0, 2);
  const shardBuf = Buffer.from(JSON.stringify({algorithm: {e: [['algorithm', '', 'n. 算法(v2)', '', '']], l: []}}), 'utf8');
  await writeFile(join(v2Dir, `${shardKey}.json`), shardBuf);
  const v2Manifest = Buffer.from(JSON.stringify({
    format: 1,
    sharding: 'sha256-prefix-2',
    schema: 'entry-tuples-v1',
    files: {[shardKey]: {bytes: shardBuf.byteLength, sha256: sha256(shardBuf)}},
  }), 'utf8');
  await writeFile(join(v2Dir, 'manifest.json'), v2Manifest);
  await writeFile(join(v2Dir, 'LICENSE.txt'), 'MIT');

  // Prepare ecdict-v3 server.
  const v3Fixture = await buildSyntheticV3Directory(join(dir, 'source-v3'), {
    slots: {
      algorithm: {e: [['algorithm', 'ˈælɡərɪðəm', 'n. 算法(v3)', '', '']], l: []},
    },
    baseWords: ['algorithm'],
    expandedWords: [],
    spelling: [['algorithm', 100]],
  });
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v3/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(v3Fixture.latestJson);
    } else if (req.url === '/dictionary/ecdict-v3/ecdict-v3.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': v3Fixture.archiveBytes.byteLength});
      res.end(v3Fixture.archiveBytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  const manager = new DictionaryManager({
    rootDirectory: rootDir,
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v3/latest.json`,
  });

  // 1) Status reports legacy ecdict-v2 ready with upgradeAvailable: true, and lookup falls back to v2!
  const before = await manager.getStatus();
  assert.equal(before.state, 'ready');
  assert.equal(before.source, 'local');
  assert.equal(before.installedVersion, 'ecdict-v2');
  assert.equal(before.upgradeAvailable, true);
  assert.ok(before.installedBytes > 0);
  const v2Lookup = await lookupDictionaryWord(manager.assets, 'algorithm');
  assert.equal(v2Lookup.entries[0]?.translation, 'n. 算法(v2)');

  // 2) startDownload() upgrades from v2 to v3 (does not short-circuit) and auto-deletes legacy ecdict-v2!
  const started = await manager.startDownload();
  assert.equal(started.state, 'downloading');
  const after = await waitForTerminalStatus(manager);
  assert.equal(after.state, 'ready');
  assert.equal(after.installedVersion, 'ecdict-v3');
  assert.equal(after.upgradeAvailable, false);
  assert.equal(existsSync(v2Dir), false, 'legacy ecdict-v2 directory must be auto-cleaned after v3 swap');
  assert.equal(existsSync(manager.v3DictionaryDirectory), true);

  // 3) Lookup now serves ecdict-v3 immediately!
  const v3Lookup = await lookupDictionaryWord(manager.assets, 'algorithm');
  assert.equal(v3Lookup.entries[0]?.translation, 'n. 算法(v3)');
  closeDictionaryV3Handle(manager.assets);
});

test('DictionaryManager rejects ecdict-v3 archive with invalid SQLite meta table before atomic swap', async t => {
  const dir = await createTempDir(t, 'bad-sqlite-meta');
  const badFixture = await buildSyntheticV3Directory(join(dir, 'bad-v3'), {
    slots: {algorithm: {e: [['algorithm', '', 'n. 算法', '', '']], l: []}},
    baseWords: ['algorithm'],
    expandedWords: [],
    spelling: [['algorithm', 100]],
    badSqliteMetaSchema: '99',
  });
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v3/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(badFixture.latestJson);
    } else if (req.url === '/dictionary/ecdict-v3/ecdict-v3.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip'});
      res.end(badFixture.archiveBytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'appData', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v3/latest.json`,
  });
  await manager.startDownload();
  const status = await waitForTerminalStatus(manager);
  assert.equal(status.state, 'failed');
  assert.match(status.lastError ?? '', /SQLite 元数据校验失败/);
  assert.equal(existsSync(manager.v3DictionaryDirectory), false);
});

test('v2 vs v3 equivalence regression for checkDictionaryWords, suggestDictionaryWord, and lookupDictionaryWord', async t => {
  const dir = await createTempDir(t, 'v2-vs-v3-parity');
  const slots: Record<string, {readonly e: readonly RawEntryTuple[]; readonly l: readonly string[]; readonly s?: readonly string[]}> = {
    algorithm: {e: [['algorithm', 'ˈælɡərɪðəm', 'n. 算法', 'step-by-step method', 's:algorithms']], l: []},
    algorithms: {e: [], l: ['algorithm']},
    empirical: {e: [['empirical', '', 'adj. 经验的', 'based on observation', '']], l: []},
    will: {e: [['will', '', 'aux. 将要', '', '']], l: []},
    "won't": {e: [["won't", '', '将不', '', '']], l: []},
    asdf: {e: [['asdf', '', '测试扩展词', '', '']], l: []},
    'end-to-end': {e: [['end-to-end', '', '端到端', '', '']], l: []},
    endtoend: {e: [], l: [], s: ['end-to-end']},
    teh: {e: [['teh', '', '', '', '']], l: []},
    the: {e: [['the', '', 'art. 这', '', '']], l: []},
  };
  const spelling: RankedWordEntry[] = [
    ['the', 1],
    ['will', 20],
    ['algorithm', 120],
    ['empirical', 200],
  ];

  const v2Assets = buildSyntheticV2Assets(slots, spelling);
  const v3Dir = join(dir, 'ecdict-v3');
  await buildSyntheticV3Directory(v3Dir, {
    slots,
    baseWords: ['algorithm', 'algorithms', 'empirical', 'the', 'will', "won't"],
    expandedWords: ['asdf', 'end-to-end'],
    spelling,
  });
  const v3Assets: ImmutableDictionaryAssets = {
    get: () => null,
    resolveLocalPath: (rel) => rel === 'dictionary/ecdict-v3/manifest.json' ? join(v3Dir, 'manifest.json') : null,
  };
  t.after(() => closeDictionaryV3Handle(v3Assets));

  const batch = ['algorithm', 'Algorithms', 'empirical', 'will', "won't", 'asdf', 'end-to-end', 'endtoend', 'teh', 'abdfa', 'algoritm'];
  const v2Check = await checkDictionaryWords(v2Assets, batch);
  const v3Check = await checkDictionaryWords(v3Assets, batch);
  assert.deepEqual(v3Check, v2Check);

  for (const query of ['algoritm', 'end--to--end', 'teh', 'empircal']) {
    const v2Suggest = await suggestDictionaryWord(v2Assets, query, 6);
    const v3Suggest = await suggestDictionaryWord(v3Assets, query, 6);
    assert.deepEqual(v3Suggest, v2Suggest, `suggest parity mismatch for ${query}`);
  }

  for (const query of ['algorithm', 'Algorithms', 'end--to--end', 'algoritm', 'empirical']) {
    const v2Lookup = await lookupDictionaryWord(v2Assets, query);
    const v3Lookup = await lookupDictionaryWord(v3Assets, query);
    assert.deepEqual(v3Lookup, v2Lookup, `lookup parity mismatch for ${query}`);
  }

  // Decode manifest check
  const manifest = decodeDictionaryV3Manifest(JSON.parse(await readFile(join(v3Dir, 'manifest.json'), 'utf8')));
  assert.equal(manifest.version, 'ecdict-v3');
});

test('real prepared 3.4M ecdict-v3 matches ecdict-v2 for spellcheck, suggest, and lookup when present on disk', async t => {
  const publicRoot = resolve('apps/web/public');
  const v3ManifestPath = join(publicRoot, 'dictionary/ecdict-v3/manifest.json');
  const v2ManifestPath = join(publicRoot, 'dictionary/ecdict-v2/manifest.json');
  if (!existsSync(v3ManifestPath) || !existsSync(v2ManifestPath)) {
    t.skip('real prepared ecdict-v3 and ecdict-v2 are not both present on disk');
    return;
  }

  const v3Assets: ImmutableDictionaryAssets = {
    get: () => null,
    resolveLocalPath: (rel) => rel === 'dictionary/ecdict-v3/manifest.json' ? v3ManifestPath : null,
  };
  const v2Assets: ImmutableDictionaryAssets = {
    async get(relativePath: string) {
      try {
        return {bytes: await readFile(join(publicRoot, relativePath))};
      } catch (cause) {
        if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return null;
        throw cause;
      }
    },
  };
  t.after(() => closeDictionaryV3Handle(v3Assets));

  const words = ['are', 'hello', 'algorithm', 'algorithms', 'running', "won't", "don't", 'agglomerate', 'in', 'tba', 'asdf', 'abdfa', 'algoritm', 'experment'];
  const v3Check = await checkDictionaryWords(v3Assets, words);
  const v2Check = await checkDictionaryWords(v2Assets, words);
  assert.deepEqual(v3Check, v2Check);

  for (const query of ['algorithm', 'algorithms', 'algoritm', 'end-to-end', 'agglomerate']) {
    const v3Lookup = await lookupDictionaryWord(v3Assets, query);
    const v2Lookup = await lookupDictionaryWord(v2Assets, query);
    assert.deepEqual(v3Lookup, v2Lookup, `real-corpus lookup parity mismatch for ${query}`);
  }

  const v3Suggest = await suggestDictionaryWord(v3Assets, 'algoritm', 6);
  const v2Suggest = await suggestDictionaryWord(v2Assets, 'algoritm', 6);
  assert.deepEqual(v3Suggest, v2Suggest);
});

