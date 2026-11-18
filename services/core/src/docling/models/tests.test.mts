import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION, modelDirectoryName, modelIdentity } from '@research-assistant/docling-service/model-resources';
import type { ModelManifest } from '@research-assistant/docling-service/model-resources';
import { ModelResources, validatedUrl } from '../models.mts';
import { FileLock } from '../file-lock.mts';

test('storage counts all model versions and removes only when unused', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-models-')); t.after(() => rm(root, { recursive: true, force: true }));
  const resources = new ModelResources(join(root, 'models')); assert.equal((await resources.storageReport()).totalBytes, 0n);
  const guard = await resources.beginRemoval(); await assert.rejects(resources.beginRemoval()); assert.equal((await resources.storageReport()).downloading, true);
  await mkdir(join(resources.root, 'old')); await mkdir(join(resources.root, 'new'));
  await writeFile(join(resources.root, 'old/model.onnx'), 'old'); await writeFile(join(resources.root, 'new/model.onnx'), 'new-model');
  assert.equal((await resources.storageReport()).totalBytes, 12n);
  const usage = await FileLock.acquire(join(resources.root, 'usage.lock'), 'shared'); await assert.rejects(resources.removeModels());
  assert.equal(await readFile(join(resources.root, 'old/model.onnx'), 'utf8'), 'old'); await usage.close();
  assert.equal((await resources.removeModels()).totalBytes, 0n); await guard.close(); assert.equal((await resources.storageReport()).totalBytes, 0n);
  assert.equal((await resources.storageReport()).downloading, false); assert.equal((await resources.status()).state, 'not_installed');
});
test('model cleanup rejects symlinks before deleting files', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-models-')), outside = await mkdtemp(join(tmpdir(), 'docling-outside-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });
  const resources = new ModelResources(join(root, 'models')), guard = await resources.beginRemoval(); t.after(() => guard.close());
  await writeFile(join(resources.root, 'keep'), 'keep'); await writeFile(join(outside, 'private'), 'untouched'); await symlink(outside, join(resources.root, 'link'));
  await assert.rejects(resources.removeModels()); assert.equal(await readFile(join(resources.root, 'keep'), 'utf8'), 'keep'); assert.equal(await readFile(join(outside, 'private'), 'utf8'), 'untouched');
});
function manifest(bytes: Buffer, version: string): ModelManifest {
  return { schemaVersion: 1, engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT, precision: 'fp32', version,
    files: [...REQUIRED_FILES, 'licenses/NOTICE'].map(path => ({ path, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })) };
}
test('permits only explicit https or loopback model channels', () => {
  for (const url of ['file:///etc/latest.json', 'http://example.com/latest.json', 'http://localhost/latest.json',
    'https://user:secret@example.com/latest.json', 'https://example.com/latest.json?key=x']) assert.throws(() => validatedUrl(url));
  assert.doesNotThrow(() => validatedUrl('http://127.0.0.1:4174/models/docling/latest.json'));
  assert.doesNotThrow(() => validatedUrl('https://example.com/models/latest.json'));
});
test('installs updates and preserves active models on corrupt download', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-install-')); t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('verified model fixture'), resources = new ModelResources(join(root, 'models')); let active = manifest(bytes, 'first'), corrupt = false;
  const server = createServer((request, response) => {
    if (request.url === '/models/latest.json') { response.end(JSON.stringify(active)); return; }
    if (request.url?.startsWith(`/models/${modelDirectoryName(active)}/`)) response.end(corrupt ? Buffer.alloc(bytes.length, 7) : bytes);
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const url = `http://127.0.0.1:${address.port}/models/latest.json`;
  const first = await resources.install(url); assert.equal(first.installedIdentity, modelIdentity(active));
  active = manifest(bytes, 'second'); const updated = await resources.install(url); assert.notEqual(updated.installedIdentity, first.installedIdentity);
  active = manifest(bytes, 'third'); corrupt = true; await assert.rejects(resources.install(url)); const retained = await resources.status();
  assert.equal(retained.state, 'failed'); assert.equal(retained.installedIdentity, updated.installedIdentity); assert.equal(retained.installedVersion, 'second');
});
