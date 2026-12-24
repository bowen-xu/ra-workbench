import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {join, resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {
  DictionaryDownloadStatusSerde,
  DictionaryManager,
  DICTIONARY_STATUS_EVENT,
  validateDictionaryManifestUrl,
  type DictionaryDownloadStatus,
} from '../../src/dictionary-manager.mts';
import {
  checkDictionaryWords,
  readDictionaryAsset,
  suggestDictionaryWord,
  type ImmutableDictionaryAssets,
} from '../../src/dictionary.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

const utf8 = (value: string): Uint8Array => Buffer.from(value, 'utf8');
const sha256 = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');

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

interface SyntheticRelease {
  readonly latestJson: string;
  readonly archiveBytes: Buffer;
  readonly filesMap: Map<string, Uint8Array>;
}

function buildSyntheticRelease(
  words: Record<string, unknown>,
  spelling: readonly (readonly [string, number])[] = [],
  options: {readonly padShardCount?: number; readonly padPayloadBytes?: number; readonly overrideArchiveSha256?: string} = {},
): SyntheticRelease {
  const filesMap = new Map<string, Uint8Array>();
  const shards = new Map<string, Record<string, unknown>>();
  for (const [word, slot] of Object.entries(words)) {
    const key = createHash('sha256').update(word).digest('hex').slice(0, 2);
    const shard = shards.get(key) ?? {};
    shard[word] = slot;
    shards.set(key, shard);
  }
  const extraCount = options.padShardCount ?? 0;
  const padText = options.padPayloadBytes ? 'x'.repeat(options.padPayloadBytes) : '';
  for (let i = 0; i < extraCount; i += 1) {
    const key = i.toString(16).padStart(2, '0');
    if (!shards.has(key)) {
      shards.set(key, padText ? {[`padword${key}`]: {e: [[`padword${key}`, '', padText, '', '']], l: []}} : {});
    }
  }

  const tarEntries: Array<{name: string; content: Buffer}> = [];
  const manifestFiles: Record<string, {bytes: number; sha256: string}> = {};
  let uncompressedBytes = 0;

  for (const [key, shard] of [...shards.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const buf = Buffer.from(JSON.stringify(shard), 'utf8');
    const fileName = `${key}.json`;
    filesMap.set(`dictionary/ecdict-v2/${fileName}`, buf);
    manifestFiles[key] = {bytes: buf.byteLength, sha256: sha256(buf)};
    tarEntries.push({name: fileName, content: buf});
    uncompressedBytes += buf.byteLength;
  }

  const spellingFiles: Record<string, {bytes: number; sha256: string}> = {};
  for (const len of [...new Set(spelling.map(([w]) => w.length))].sort((a, b) => a - b)) {
    const name = `spelling-${String(len).padStart(2, '0')}.json`;
    const buf = Buffer.from(JSON.stringify(spelling.filter(([w]) => w.length === len)), 'utf8');
    filesMap.set(`dictionary/ecdict-v2/${name}`, buf);
    spellingFiles[name] = {bytes: buf.byteLength, sha256: sha256(buf)};
    tarEntries.push({name, content: buf});
    uncompressedBytes += buf.byteLength;
  }

  const innerManifest = Buffer.from(JSON.stringify({
    format: 1,
    source: 'ECDICT',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    corpus: 'stardict-with-base-fallback-v1',
    sharding: 'sha256-prefix-2',
    schema: 'entry-tuples-v1',
    entryCount: Object.keys(words).length + extraCount,
    files: manifestFiles,
    suggestions: {schema: 'strip-and-spelling-v1', files: spellingFiles},
  }), 'utf8');
  filesMap.set('dictionary/ecdict-v2/manifest.json', innerManifest);
  tarEntries.push({name: 'manifest.json', content: innerManifest});
  uncompressedBytes += innerManifest.byteLength;

  const license = Buffer.from('MIT License\nECDICT synthetic fixture\n', 'utf8');
  tarEntries.push({name: 'LICENSE.txt', content: license});
  uncompressedBytes += license.byteLength;

  tarEntries.sort((a, b) => a.name.localeCompare(b.name));
  const archiveBytes = packTarGz(tarEntries);
  const latest = {
    schemaVersion: 1,
    version: 'ecdict-v2',
    corpus: 'stardict-with-base-fallback-v1',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    entryCount: Object.keys(words).length + extraCount,
    fileCount: tarEntries.length,
    uncompressedBytes,
    archive: {
      path: 'ecdict-v2.tar.gz',
      sizeBytes: archiveBytes.byteLength,
      sha256: options.overrideArchiveSha256 ?? sha256(archiveBytes),
    },
  };
  return {latestJson: JSON.stringify(latest), archiveBytes, filesMap};
}

async function createTempDir(t: TestContext, label: string): Promise<string> {
  const parent = resolve('.tmp/stages-3/dictionary-download');
  await mkdir(parent, {recursive: true});
  const dir = await mkdtemp(join(parent, `${label}-`));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function startFixtureServer(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{readonly baseUrl: string; readonly port: number; readonly close: () => Promise<void>}> {
  const server = createServer(handler);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const close = () => new Promise<void>(done => {
    server.close(() => done());
    server.closeAllConnections();
  });
  t.after(close);
  const port = (server.address() as AddressInfo).port;
  return {baseUrl: `http://127.0.0.1:${port}`, port, close};
}

function makeCommandContext(
  root: string,
  manager: DictionaryManager,
  events: Array<{readonly name: string; readonly status: DictionaryDownloadStatus}>,
): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PORT');};
  const app = new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.15',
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
    runtimeEvents: new RuntimeEvents((name, payload) => {
      if (name === DICTIONARY_STATUS_EVENT) {
        events.push({name, status: DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload))});
      }
    }),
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

async function waitForTerminalStatus(
  manager: DictionaryManager,
  timeoutMs = 15_000,
): Promise<DictionaryDownloadStatus> {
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

function decodeResult<T>(reply: Awaited<ReturnType<typeof dispatchCoreCommand>>): T {
  assert.equal(reply.ok, true, `expected ok reply, got ${JSON.stringify(reply)}`);
  if (!reply.ok || reply.result.kind !== 'json') throw new Error('expected json reply');
  return JSON.parse(Buffer.from(reply.result.bytes).toString('utf8')) as T;
}

test('full lifecycle via Core commands downloads, verifies, extracts, invalidates cache, and serves lookups immediately', async t => {
  const dir = await createTempDir(t, 'lifecycle');
  const release = buildSyntheticRelease(
    {
      algorithm: {e: [['algorithm', 'ˈælɡərɪðəm', 'n. 算法', '', '']], l: []},
      empirical: {e: [['empirical', '', 'adj. 经验的', '', '']], l: []},
    },
    [['algorithm', 100], ['empirical', 200]],
  );
  let archiveRequests = 0;
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json; charset=utf-8'});
      res.end(release.latestJson);
      return;
    }
    if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      archiveRequests += 1;
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': release.archiveBytes.byteLength});
      res.end(release.archiveBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const events: Array<{readonly name: string; readonly status: DictionaryDownloadStatus}> = [];
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'data', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
    emit: (name, payload: JsonValue) => {
      if (name === DICTIONARY_STATUS_EVENT) {
        events.push({name, status: DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload))});
      }
    },
  });
  const ctx = makeCommandContext(dir, manager, events);

  // 1) Initially not installed; check_dictionary_words returns available: false.
  const initialStatus = decodeResult<DictionaryDownloadStatus>(
    await dispatchCoreCommand(ctx, 'req-1', 'get_dictionary_status', utf8('{}')),
  );
  assert.equal(initialStatus.state, 'not_installed');
  assert.equal(initialStatus.source, null);
  assert.equal(initialStatus.installedVersion, null);
  assert.equal(initialStatus.installedBytes, 0);
  assert.deepEqual(await checkDictionaryWords(manager.assets, ['algorithm', 'algoritm']), {
    unknown: [],
    extended: [],
    available: false,
  });
  await assert.rejects(() => readDictionaryAsset(manager.assets, 'manifest.json'), /本地词库资源缺失/);

  // 2) Start download asynchronously via Core IPC (returns quickly without blocking).
  const started = decodeResult<DictionaryDownloadStatus>(
    await dispatchCoreCommand(ctx, 'req-2', 'download_dictionary', utf8('{}')),
  );
  assert.equal(started.state, 'downloading');

  const finalStatus = await waitForTerminalStatus(manager);
  assert.equal(finalStatus.state, 'ready');
  assert.equal(finalStatus.source, 'local');
  assert.equal(finalStatus.installedVersion, 'ecdict-v2');
  assert.equal(finalStatus.progressPercent, 100);
  assert.ok(finalStatus.installedBytes > 0);
  assert.equal(finalStatus.lastError, null);

  // Verify stage progression events were emitted cleanly.
  const states = events.map(entry => entry.status.state);
  assert.ok(states.includes('downloading'), `expected downloading in ${states.join(',')}`);
  assert.ok(states.includes('verifying'), `expected verifying in ${states.join(',')}`);
  assert.ok(states.includes('extracting'), `expected extracting in ${states.join(',')}`);
  assert.equal(states.at(-1), 'ready');

  // Verify no leftover staging directories or archive files.
  const rootEntries = await readdir(manager.rootDirectory);
  assert.equal(rootEntries.some(name => name.startsWith('.download-') || name.endsWith('.tar.gz')), false);
  assert.ok(rootEntries.includes('ecdict-v2'));

  // 3) Cache was invalidated: read, spellcheck, and suggest immediately work!
  const manifestText = await readDictionaryAsset(manager.assets, 'manifest.json');
  assert.equal(JSON.parse(manifestText).format, 1);
  const check = await checkDictionaryWords(manager.assets, ['algorithm', 'empirical', 'algoritm']);
  assert.equal(check.available, true);
  assert.deepEqual(check.unknown, ['algoritm']);
  const suggest = await suggestDictionaryWord(manager.assets, 'algoritm', 4);
  assert.equal(suggest.available, true);
  assert.equal(suggest.suggestions[0]?.word, 'algorithm');

  // 4) Idempotent re-call to download_dictionary when already ready does not re-download.
  const again = decodeResult<DictionaryDownloadStatus>(
    await dispatchCoreCommand(ctx, 'req-3', 'download_dictionary', utf8('{}')),
  );
  assert.equal(again.state, 'ready');
  assert.equal(archiveRequests, 1);
});

test('mid-download cancellation aborts HTTP stream, cleans staging, and refuses delete while active', async t => {
  const dir = await createTempDir(t, 'cancel-download');
  const release = buildSyntheticRelease(
    {algorithm: {e: [['algorithm', '', '算法', '', '']], l: []}},
    [['algorithm', 10]],
    {padShardCount: 16, padPayloadBytes: 2048},
  );
  const firstChunkSent = Promise.withResolvers<void>();
  let streamAborted = false;
  let heldResponse: ServerResponse | null = null;
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(release.latestJson);
      return;
    }
    if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      heldResponse = res;
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': release.archiveBytes.byteLength});
      res.write(release.archiveBytes.subarray(0, 64));
      req.once('close', () => {streamAborted = true;});
      firstChunkSent.resolve();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => {heldResponse?.destroy();});

  const events: Array<{readonly name: string; readonly status: DictionaryDownloadStatus}> = [];
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'data', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
    emit: (name, payload) => {
      if (name === DICTIONARY_STATUS_EVENT) {
        events.push({name, status: DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload))});
      }
    },
  });
  const ctx = makeCommandContext(dir, manager, events);

  // Idle cancel returns false.
  assert.equal(decodeResult<boolean>(await dispatchCoreCommand(ctx, 'req-0', 'cancel_dictionary_download', utf8('{}'))), false);

  await dispatchCoreCommand(ctx, 'req-1', 'download_dictionary', utf8('{}'));
  await firstChunkSent.promise;

  // Deleting while download is active must be refused with a declared string error.
  const deleteWhileActive = await dispatchCoreCommand(ctx, 'req-2', 'delete_dictionary_assets', utf8('{}'));
  assert.equal(deleteWhileActive.ok, false);
  if (!deleteWhileActive.ok) {
    assert.equal(deleteWhileActive.error.kind, 'declared');
    if (deleteWhileActive.error.kind === 'declared') {
      assert.match(Buffer.from(deleteWhileActive.error.bytes).toString('utf8'), /正在下载/);
    }
  }

  // Cancel active download -> returns true, cleans staging, leaves no ecdict-v2.
  const cancelled = decodeResult<boolean>(
    await dispatchCoreCommand(ctx, 'req-3', 'cancel_dictionary_download', utf8('{}')),
  );
  assert.equal(cancelled, true);

  const status = await manager.getStatus();
  assert.equal(status.state, 'cancelled');
  assert.equal(status.source, null);
  assert.equal(status.installedBytes, 0);
  assert.equal(events.at(-1)?.status.state, 'cancelled');

  const rootEntries = await readdir(manager.rootDirectory);
  assert.equal(rootEntries.some(name => name.startsWith('.download-') || name === 'ecdict-v2'), false);
  await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
  assert.equal(streamAborted, true);
});

test('high-throughput multi-MB streaming cancellation closes file handles cleanly without stream-destroyed crashes', async t => {
  const dir = await createTempDir(t, 'cancel-multimb');
  const totalBytes = 16 * 1024 * 1024;
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  const latest = JSON.stringify({
    schemaVersion: 1,
    version: 'ecdict-v2',
    corpus: 'stardict-with-base-fallback-v1',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    entryCount: 1,
    fileCount: 2,
    uncompressedBytes: totalBytes,
    archive: {path: 'ecdict-v2.tar.gz', sizeBytes: totalBytes, sha256: 'a'.repeat(64)},
  });
  const timers = new Set<ReturnType<typeof setInterval>>();
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(latest);
      return;
    }
    if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': totalBytes});
      let sent = 0;
      const timer = setInterval(() => {
        if (res.destroyed || sent >= totalBytes) {
          clearInterval(timer);
          timers.delete(timer);
          if (!res.destroyed) res.end();
          return;
        }
        // Push multiple chunks per tick to trigger active file I/O when abort arrives.
        for (let burst = 0; burst < 8 && sent < totalBytes && !res.destroyed; burst += 1) {
          const remaining = Math.min(chunk.byteLength, totalBytes - sent);
          res.write(remaining === chunk.byteLength ? chunk : chunk.subarray(0, remaining));
          sent += remaining;
        }
      }, 5);
      timers.add(timer);
      req.once('close', () => {
        clearInterval(timer);
        timers.delete(timer);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => {
    for (const timer of timers) clearInterval(timer);
    timers.clear();
  });

  const reachedFourMb = Promise.withResolvers<void>();
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'data', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
    emit: (name, payload) => {
      if (name !== DICTIONARY_STATUS_EVENT) return;
      const decoded = DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload));
      if (decoded.state === 'downloading' && decoded.downloadedBytes >= 4 * 1024 * 1024) {
        reachedFourMb.resolve();
      }
    },
  });

  await manager.startDownload();
  await reachedFourMb.promise;
  const cancelled = await manager.cancelDownload();
  assert.equal(cancelled, true);

  // Give event loop a moment to ensure no late ERR_STREAM_DESTROYED fires.
  await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
  const status = await manager.getStatus();
  assert.equal(status.state, 'cancelled');
  const rootEntries = await readdir(manager.rootDirectory);
  assert.equal(rootEntries.some(name => name.startsWith('.download-') || name === 'ecdict-v2'), false);
});

test('mid-extraction cancellation aborts tar extraction cleanly without leaving partial files', async t => {
  const dir = await createTempDir(t, 'cancel-extract');
  // 180 padded shards ensure extraction spans many gzip chunks & event-loop yields.
  const release = buildSyntheticRelease(
    {algorithm: {e: [['algorithm', '', '算法', '', '']], l: []}},
    [['algorithm', 10]],
    {padShardCount: 180, padPayloadBytes: 32_768},
  );
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(release.latestJson);
      return;
    }
    if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip', 'content-length': release.archiveBytes.byteLength});
      res.end(release.archiveBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const extractingEntered = Promise.withResolvers<void>();
  const manager = new DictionaryManager({
    rootDirectory: join(dir, 'data', 'dictionary'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
    emit: (name, payload) => {
      if (name !== DICTIONARY_STATUS_EVENT) return;
      const decoded = DictionaryDownloadStatusSerde.decode(encodeJsonValue(payload));
      if (decoded.state === 'extracting') extractingEntered.resolve();
    },
  });

  await manager.startDownload();
  await extractingEntered.promise;
  const cancelled = await manager.cancelDownload();
  assert.equal(cancelled, true);

  const status = await manager.getStatus();
  assert.equal(status.state, 'cancelled');
  const rootEntries = await readdir(manager.rootDirectory);
  assert.equal(rootEntries.some(name => name.startsWith('.download-') || name === 'ecdict-v2'), false);
});

test('checksum mismatch, malicious tar entries, unreachable server, and invalid manifest URL fail cleanly', async t => {
  // 1) Manifest URL policy rejects non-loopback HTTP and non-latest.json URLs.
  assert.throws(() => validateDictionaryManifestUrl('http://example.com/dictionary/ecdict-v2/latest.json'));
  assert.throws(() => validateDictionaryManifestUrl('http://127.0.0.1:4174/dictionary/ecdict-v2/other.json'));
  assert.equal(validateDictionaryManifestUrl('http://127.0.0.1:4174/dictionary/ecdict-v2/latest.json').hostname, '127.0.0.1');
  assert.equal(validateDictionaryManifestUrl('https://assets.example.org/dictionary/ecdict-v2/latest.json').protocol, 'https:');

  // 2) Archive SHA-256 mismatch cleans staging and surfaces sanitized error.
  const dir = await createTempDir(t, 'failures');
  const badChecksumRelease = buildSyntheticRelease(
    {algorithm: {e: [['algorithm', '', '算法', '', '']], l: []}},
    [],
    {overrideArchiveSha256: '0'.repeat(64)},
  );
  const badServer = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(badChecksumRelease.latestJson);
    } else if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip'});
      res.end(badChecksumRelease.archiveBytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const badManager = new DictionaryManager({
    rootDirectory: join(dir, 'bad-checksum'),
    manifestUrl: `${badServer.baseUrl}/dictionary/ecdict-v2/latest.json`,
  });
  await badManager.startDownload();
  const badStatus = await waitForTerminalStatus(badManager);
  assert.equal(badStatus.state, 'failed');
  assert.match(badStatus.lastError ?? '', /完整性校验失败/);
  assert.equal((await readdir(badManager.rootDirectory)).some(name => name.startsWith('.download-') || name === 'ecdict-v2'), false);

  // 3) Malicious symlink entry in tar archive is rejected before installation.
  const evilArchive = packTarGz([
    {name: 'manifest.json', content: Buffer.from('{}', 'utf8'), typeflag: 0x32 /* symlink */},
  ]);
  const evilLatest = JSON.stringify({
    schemaVersion: 1,
    version: 'ecdict-v2',
    corpus: 'stardict-with-base-fallback-v1',
    ref: 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b',
    entryCount: 1,
    fileCount: 2,
    uncompressedBytes: 1024,
    archive: {path: 'ecdict-v2.tar.gz', sizeBytes: evilArchive.byteLength, sha256: sha256(evilArchive)},
  });
  const evilServer = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(evilLatest);
    } else {
      res.writeHead(200, {'content-type': 'application/gzip'});
      res.end(evilArchive);
    }
  });
  const evilManager = new DictionaryManager({
    rootDirectory: join(dir, 'evil-tar'),
    manifestUrl: `${evilServer.baseUrl}/dictionary/ecdict-v2/latest.json`,
  });
  await evilManager.startDownload();
  const evilStatus = await waitForTerminalStatus(evilManager);
  assert.equal(evilStatus.state, 'failed');
  assert.match(evilStatus.lastError ?? '', /不支持的条目类型/);
  assert.equal((await readdir(evilManager.rootDirectory)).some(name => name.startsWith('.download-') || name === 'ecdict-v2'), false);

  // 4) Unreachable local service gives actionable core:serve error.
  const closedServer = await startFixtureServer(t, (_req, res) => {res.writeHead(404); res.end();});
  await closedServer.close();
  const offlineManager = new DictionaryManager({
    rootDirectory: join(dir, 'offline'),
    manifestUrl: `${closedServer.baseUrl}/dictionary/ecdict-v2/latest.json`,
  });
  await offlineManager.startDownload();
  const offlineStatus = await waitForTerminalStatus(offlineManager);
  assert.equal(offlineStatus.state, 'failed');
  assert.match(offlineStatus.lastError ?? '', /core:serve/);
});

test('delete_dictionary_assets reclaims space, rejects symlinks, invalidates cache, and preserves bundled fallback', async t => {
  const dir = await createTempDir(t, 'delete-and-fallback');
  const bundledRelease = buildSyntheticRelease(
    {bundledword: {e: [['bundledword', '', '内置词', '', '']], l: []}},
    [['bundledword', 50]],
  );
  const localRelease = buildSyntheticRelease(
    {localword: {e: [['localword', '', '本地词', '', '']], l: []}},
    [['localword', 10]],
  );
  const bundledAssets: ImmutableDictionaryAssets = {
    get(relativePath: string) {
      const data = bundledRelease.filesMap.get(relativePath);
      return data ? {bytes: data} : null;
    },
  };
  const server = await startFixtureServer(t, (req, res) => {
    if (req.url === '/dictionary/ecdict-v2/latest.json') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(localRelease.latestJson);
    } else if (req.url === '/dictionary/ecdict-v2/ecdict-v2.tar.gz') {
      res.writeHead(200, {'content-type': 'application/gzip'});
      res.end(localRelease.archiveBytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  // Case A: Bundled fallback works when local is absent.
  const fallbackManager = new DictionaryManager({
    rootDirectory: join(dir, 'with-bundled'),
    bundledAssets,
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
  });
  const bundledStatus = await fallbackManager.getStatus();
  assert.equal(bundledStatus.state, 'ready');
  assert.equal(bundledStatus.source, 'bundled');
  assert.equal(bundledStatus.installedBytes, 0);
  const bundledCheck = await checkDictionaryWords(fallbackManager.assets, ['bundledword', 'localword']);
  assert.equal(bundledCheck.available, true);
  assert.deepEqual(bundledCheck.unknown, ['localword']);

  // Case B: Download locally without bundled, verify delete reclaims space & invalidates cache.
  const localManager = new DictionaryManager({
    rootDirectory: join(dir, 'local-only'),
    manifestUrl: `${server.baseUrl}/dictionary/ecdict-v2/latest.json`,
  });
  await localManager.startDownload();
  const ready = await waitForTerminalStatus(localManager);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.source, 'local');
  assert.ok(ready.installedBytes > 0);
  assert.equal((await checkDictionaryWords(localManager.assets, ['localword'])).available, true);

  // Plant a symlink inside ecdict-v2 -> delete must refuse without deleting outside target!
  const outsideFile = join(dir, 'outside-secret.txt');
  await writeFile(outsideFile, 'keep-me');
  const plantedLink = join(localManager.localDictionaryDirectory, 'evil-link');
  await symlink(outsideFile, plantedLink);
  await assert.rejects(() => localManager.deleteAssets(), /符号链接/);
  await rm(plantedLink, {force: true});

  // After removing the planted symlink, delete succeeds, reclaims space, and invalidates cache.
  const deleted = await localManager.deleteAssets();
  assert.equal(deleted.state, 'not_installed');
  assert.equal(deleted.source, null);
  assert.equal(deleted.installedVersion, null);
  assert.equal(deleted.installedBytes, 0);
  assert.deepEqual(await checkDictionaryWords(localManager.assets, ['localword']), {
    unknown: [],
    extended: [],
    available: false,
  });

  // Attaching bundled fallback afterwards restores bundled access immediately.
  localManager.setBundledAssets(bundledAssets);
  const afterFallback = await localManager.getStatus();
  assert.equal(afterFallback.state, 'ready');
  assert.equal(afterFallback.source, 'bundled');
  assert.equal((await checkDictionaryWords(localManager.assets, ['bundledword'])).available, true);
});
