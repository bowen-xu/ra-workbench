import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import { SOURCE_ENGINE_VERSION, SERVICE_REVISION } from './model-resources.mts';
import { migrate } from '../storage/testing-migrations.mts';
import { acquireStartLock, configureModelEnvironment } from './launcher.mts';
import { DoclingServiceManager } from './manager.mts';
import { buildConvertPdfPayload, convertPdf } from './manager/conversion.mts';
import { clearPageCacheOnDisk, PAGE_CACHE_ACTIVE_SKIPPED_WARNING, pageCacheStorageBytes } from './page-cache.mts';
import { ParseControl } from './task-control.mts';
import { DoclingCommandError } from './error.mts';
import { AppStore } from '../storage/app-store.mts';
import { startContentGc } from '../content/commands.mts';
import { ContentGcManager } from '../content/gc-manager.mts';
import { shouldStartOnAppStart } from './index.mts';
import { RegistryRecordSerde, decodeStatus, decodeLeaseGranted, decodeHeartbeatAck, validateModelIdentity, validateRegistry, validateStatus } from './protocol.mts';
import { getSettings, listParseRuns, saveParseResponse, saveSettings } from './repository.mts';
import { readPage } from './overlay-repository.mts';
import { migratedConnection, insertAttachmentFixture, saveRun, registryRecord, settings, migrateThrough } from './tests/fixture.mts';

test('saves docling settings with fallback range', async t => {
  const db = await migratedConnection(); t.after(() => db.close());
  const saved = await saveSettings(db, { ...settings(), modelManifestUrl: 'https://example.com/models/latest.json', fallbackEndPort: 5020 });
  assert.equal(saved.enabled, true); assert.equal(saved.modelManifestUrl, 'https://example.com/models/latest.json'); assert.equal(saved.defaultPort, 5001); assert.equal(saved.fallbackEndPort, 5020);
});
test('rejects invalid fallback range', async t => { const db = await migratedConnection(); t.after(() => db.close()); await assert.rejects(saveSettings(db, { ...settings(), fallbackStartPort: 5020, fallbackEndPort: 5010 })); });
test('builds docling convert source payload for file sources', () => {
  assert.deepEqual(buildConvertPdfPayload(Buffer.from('pdf bytes'), 'sample.pdf'), { sources: [{ kind: 'file', filename: 'sample.pdf', base64_string: 'cGRmIGJ5dGVz' }], options: { from_formats: ['pdf'], to_formats: ['json'] } });
  assert.deepEqual(buildConvertPdfPayload(Buffer.from('pdf bytes'), 'sample.pdf', 45_000n), {
    sources: [{ kind: 'file', filename: 'sample.pdf', base64_string: 'cGRmIGJ5dGVz' }],
    options: { from_formats: ['pdf'], to_formats: ['json'], page_timeout_ms: 45_000 },
  });
});
test('startup policy follows enabled setting', async t => {
  const db = await migratedConnection(); t.after(() => db.close()); const value = await getSettings(db);
  assert.equal(shouldStartOnAppStart(value), true); assert.equal(value.modelManifestUrl, 'http://127.0.0.1:4174/models/docling/latest.json'); value.enabled = false; assert.equal(shouldStartOnAppStart(value), false);
});
test('accepts matching loopback daemon registry and status', () => {
  const record = registryRecord(); const status = decodeStatus({ ...record, serviceRevision: SERVICE_REVISION, activeClientCount: 1, activeRequestCount: 0 });
  validateRegistry(record); validateStatus(record, status); status.serviceRevision = 0; assert.throws(() => validateStatus(record, status), { kind: 'Incompatible' });
});
test('lease messages allow missing observability counts', () => {
  const granted = decodeLeaseGranted({ type: 'lease', leaseId: 'lease-1', serviceInstanceId: 'service-1', heartbeatIntervalMs: 10_000, leaseTimeoutMs: 30_000 });
  const ack = decodeHeartbeatAck({ type: 'heartbeatAck', leaseId: 'lease-1' }); assert.equal(granted.activeClientCount, 1); assert.equal(granted.activeRequestCount, null); assert.equal(ack.activeClientCount, null); assert.equal(ack.activeRequestCount, null);
});
test('rejects non loopback or incompatible daemon registry', () => {
  assert.throws(() => validateRegistry({ ...registryRecord(), httpBaseUrl: 'http://0.0.0.0:5001' }));
  assert.throws(() => validateRegistry({ ...registryRecord(), protocolVersion: 999 }), { kind: 'Incompatible' });
});
test('launched daemon owns its macOS tray and keeps the pinned CPU environment', () => {
  const environment = configureModelEnvironment({ELECTRON_RUN_AS_NODE: '1', DOCLING_RS_EP: 'cuda', ORT_DISABLE_TELEMETRY: '1'}, '/tmp/docling-models');
  assert.equal(environment.RESEARCH_ASSISTANT_DOCLING_HEADLESS, undefined);
  assert.equal(environment.DOCLING_RS_EP, 'cpu');
});
test('parsing never starts disconnected service and startup is attempted once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-manager-')); t.after(() => rm(root, { recursive: true, force: true }));
  const manager = DoclingServiceManager.fromPaths(root, join(root, 'not-executable')), value = settings();
  await assert.rejects(manager.requireConnected(value), { kind: 'ManualStartRequired' });
  const errors = await Promise.allSettled([manager.startOnAppStart(value), manager.startOnAppStart(value)]);
  assert.equal(errors.filter(result => result.status === 'rejected' && result.reason.kind === 'Models').length, 1);
  assert.equal(errors.filter(result => result.status === 'rejected' && result.reason.kind === 'ManualStartRequired').length, 1);
  await assert.rejects(manager.requireConnected(value), { kind: 'ManualStartRequired' }); await assert.rejects(manager.startService(value), { kind: 'Models' }); await assert.rejects(manager.startOnAppStart(value), { kind: 'ManualStartRequired' });
});
test('live unresponsive registry is not replaced', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-manager-')); t.after(() => rm(root, { recursive: true, force: true }));
  const record = { ...registryRecord(), pid: process.pid, httpBaseUrl: 'http://127.0.0.1:9', websocketUrl: 'ws://127.0.0.1:9/local-service/v1/lease' };
  const serialized = Buffer.from(RegistryRecordSerde.encode(record)).toString('utf8');
  const path = join(root, 'docling-service.json'); await writeFile(path, serialized); await writeFile(join(root, 'docling-service.token'), 'synthetic-fixture-token');
  const manager = DoclingServiceManager.fromPaths(root, join(root, 'daemon.mjs'));
  await assert.rejects(manager.discoverAndConnect(settings(), false), { kind: 'ManualStartRequired' });
  await assert.rejects(manager.discoverAndConnect(settings(), true), { kind: 'Unresponsive' }); assert.equal(await readFile(path, 'utf8'), serialized);
});
test('startup lock serializes concurrent clients', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-manager-')); t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'start.lock'), first = await acquireStartLock(path); let acquired = false;
  const second = acquireStartLock(path).then(lock => { acquired = true; return lock; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(acquired, false); await first.close(); await (await second).close();
});
test('stores raw docling response and json content', async t => {
  const db = await migratedConnection(); t.after(() => db.close()); await insertAttachmentFixture(db);
  const saved = await saveParseResponse(db, { itemId: 'item-1', attachmentId: 'att-1', contentSha256: 'a'.repeat(64), serviceBaseUrl: 'http://127.0.0.1:5001',
    doclingStatus: 'success', parseStatus: 'success', jsonContent: { body: { children: [] } }, rawResponse: { status: 'success', document: { json_content: { body: { children: [] } } } }, errorMessage: null, processingTimeSeconds: 1.25 });
  assert.equal(saved.attachmentId, 'att-1'); assert.equal(saved.parseStatus, 'success'); assert.deepEqual(saved.jsonContent, { body: { children: [] } }); assert.equal((await listParseRuns(db, 'item-1')).length, 1);
});
test('selects latest successful docling parse run for overlay', async t => {
  const db = await migratedConnection(); t.after(() => db.close()); await insertAttachmentFixture(db);
  const older = await saveRun(db, 'success', '2026-08-09T00:00:00.000Z'), partial = await saveRun(db, 'partial_success', '2026-08-09T00:10:00.000Z'); await saveRun(db, 'failure', '2026-08-09T00:20:00.000Z');
  const selected = await readPage(db, 'att-1', 0); assert.notEqual(selected.parseRunId, older); assert.equal(selected.parseRunId, partial);
});
test('reports missing overlay parse run without successful result', async t => {
  const db = await migratedConnection(); t.after(() => db.close()); await insertAttachmentFixture(db); await saveRun(db, 'failure', '2026-08-09T00:20:00.000Z'); await assert.rejects(readPage(db, 'att-1', 0), { kind: 'ParseRunNotFound' });
});
test('native model settings upgrade preserves old config parse and reopens', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-upgrade-')); t.after(() => rm(root, { recursive: true, force: true })); const path = join(root, 'upgrade.sqlite');
  const db = await sqlite3.open(path); await migrateThrough(db, 182);
  await db.run("update docling_settings set conda_environment='legacy-research',request_timeout_ms=120000 where id=1");
  await migrate(db);
  await insertAttachmentFixture(db); await saveRun(db, 'success', '2026-10-01T00:00:00Z');
  assert.equal((await getSettings(db)).modelManifestUrl, 'http://127.0.0.1:4174/models/docling/latest.json'); assert.equal((await getSettings(db)).requestTimeoutMs, 120000n); assert.equal((await listParseRuns(db, 'item-1')).length, 1);
  assert.equal((await db.get<{ conda_environment: string }>('select conda_environment from docling_settings where id=1'))?.conda_environment, 'legacy-research'); await db.close();
  const reopened = await sqlite3.open(path); t.after(() => reopened.close()); await migrate(reopened); assert.equal((await listParseRuns(reopened, 'item-1')).length, 1);
});
test('native service must match selected FP32 model identity', () => {
  const record = { ...registryRecord(), modelIdentity: 'expected-model', precision: 'fp32', doclingServeVersion: SOURCE_ENGINE_VERSION };
  const status = decodeStatus({ schemaVersion: 1, protocolVersion: 2, serviceInstanceId: record.serviceInstanceId, state: 'ready', modelIdentity: 'expected-model', precision: 'fp32' });
  validateModelIdentity(record, status, 'expected-model'); status.modelIdentity = 'different-model'; assert.throws(() => validateModelIdentity(record, status, 'expected-model'));
  status.modelIdentity = record.modelIdentity; status.precision = 'int8'; assert.throws(() => validateModelIdentity(record, status, 'expected-model'));
});
test('page cache storage measures and clears cached pages while rejecting symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-page-cache-'));
  const outside = await mkdtemp(join(tmpdir(), 'docling-page-cache-outside-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const cacheDir = join(root, 'page-cache');
  assert.equal(await pageCacheStorageBytes(cacheDir), 0n);
  const docDir = join(cacheDir, 'a'.repeat(64));
  await mkdir(docDir, { recursive: true });
  await writeFile(join(docDir, 'page-000000.json'), '{"ok":1}');
  await writeFile(join(docDir, 'page-000001.json'), '{"ok":22}');
  assert.equal(await pageCacheStorageBytes(cacheDir), 17n);
  if (process.platform !== 'win32') {
    await writeFile(join(outside, 'secret.txt'), 'keep');
    await symlink(outside, join(cacheDir, 'link'));
    await assert.rejects(clearPageCacheOnDisk(cacheDir), { kind: 'File' });
    assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'keep');
    await rm(join(cacheDir, 'link'));
  }
  const report = await clearPageCacheOnDisk(cacheDir);
  assert.equal(report.deletedBytes, 17n);
  assert.equal(report.deletedFileCount, 2n);
  assert.equal(await pageCacheStorageBytes(cacheDir), 0n);
});
test('convertPdf forwards per-page timeout and surfaces structured page_timeout diagnostics', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-convert-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pdfPath = join(root, 'sample.pdf');
  await writeFile(pdfPath, '%PDF-1.4\n%%EOF\n');
  let receivedTimeout: unknown;
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/convert/source') {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { options?: { page_timeout_ms?: unknown } };
        receivedTimeout = body.options?.page_timeout_ms;
        res.statusCode = 408;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          error: 'page_timeout',
          page: 7,
          timeoutMs: 12000,
          cachedPages: 6,
          totalPages: 20,
          message: '第 7 页解析超过单页超时限制（12000 毫秒）；已缓存 6/20 页，下次解析将自动续传',
        }));
      });
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/local-service/v1/conversions/')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ stage: 'parsing', completedPages: 6, totalPages: 20 }));
      return;
    }
    res.statusCode = 200;
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const manager = DoclingServiceManager.fromPaths(root, join(root, 'daemon'));
  const control = new ParseControl();
  const error = await convertPdf(manager, {
    baseUrl: `http://127.0.0.1:${address.port}`, token: 'tok', port: address.port,
    instanceId: 'inst', pid: process.pid, leaseId: 'lease', modelIdentity: null,
  }, pdfPath, 'sample.pdf', 12_000n, control).catch(cause => cause);
  assert.equal(receivedTimeout, 12_000);
  assert.ok(error instanceof Error);
  const command = new DoclingCommandError(error as never);
  assert.equal(command.code, 'response_timeout');
  assert.match(command.message, /第 7 页解析超时/);
  assert.match(command.message, /已缓存 6\/20 页/);
  assert.ok(command.message.includes(control.id));
});
test('clearPageCache calls connected daemon endpoint and startContentGc cleans offline page cache', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-gc-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clearCalls = 0;
  const server = createServer((req, res) => {
    if (req.method === 'DELETE' && req.url === '/local-service/v1/page-cache') {
      assert.equal(req.headers['x-api-key'], 'tok');
      clearCalls += 1;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ deletedBytes: 512, deletedFileCount: 3, skippedActiveCount: 1 }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const connectedManager = DoclingServiceManager.fromPaths(join(root, 'connected'), join(root, 'daemon'));
  connectedManager.state.service = {
    baseUrl: `http://127.0.0.1:${address.port}`, token: 'tok', port: address.port,
    instanceId: 'inst', pid: process.pid, leaseId: 'lease', modelIdentity: null,
  };
  connectedManager.state.state = 'connected';
  const daemonCleared = await connectedManager.clearPageCache();
  assert.equal(clearCalls, 1);
  assert.equal(daemonCleared.deletedBytes, 512n);
  assert.equal(daemonCleared.deletedFileCount, 3n);
  assert.deepEqual(daemonCleared.warnings, [PAGE_CACHE_ACTIVE_SKIPPED_WARNING]);

  // Offline cleanup wired through startContentGc frees Docling page cache alongside content GC.
  const offlineDir = join(root, 'offline');
  const offlineManager = DoclingServiceManager.fromPaths(offlineDir, join(root, 'daemon'));
  const cachedDocDir = join(offlineManager.pageCacheDirectory(), 'b'.repeat(64));
  await mkdir(cachedDocDir, { recursive: true });
  await writeFile(join(cachedDocDir, 'page-000000.json'), '{"cached":true}');
  assert.equal(await offlineManager.pageCacheBytes(), 15n);

  const objectsDir = join(root, 'objects');
  await mkdir(objectsDir, { recursive: true });
  const db = await migratedConnection();
  t.after(() => db.close());
  await db.run("update content_gc_state set backfill_status = 'complete' where id = 1");
  const store = await AppStore.forTest(db, objectsDir);
  const gcReport = await startContentGc(store, new ContentGcManager(), false, offlineManager);
  assert.equal(gcReport.deletedBytes, 15n);
  assert.equal(gcReport.deletedObjectCount, 1n);
  assert.equal(await offlineManager.pageCacheBytes(), 0n);
});
