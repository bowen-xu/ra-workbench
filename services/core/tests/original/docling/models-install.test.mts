/** Complete original models/tests.rs install/check/current/corruption scenario. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ModelResources} from '../../../src/docling/models.mts';
import {REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION, verifyModelResources} from '@research-assistant/docling-service/model-resources';
import type {ModelManifest} from '@research-assistant/docling-service/model-resources';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

function manifest(bytes: Uint8Array, version: string): ModelManifest {
  return {schemaVersion: 1, engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT,
    precision: 'fp32', version, files: [...REQUIRED_FILES, 'licenses/NOTICE'].map(path => ({path,
      sizeBytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex')}))};
}

test('installs_updates_and_preserves_active_models_on_corrupt_download', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-model-original-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const resources = new ModelResources(root);
  let served = {manifest: manifest(Buffer.from('first'), 'v1'), bytes: Buffer.from('first')};
  const server = createServer((request, response) => {
    // Exactly the original test server: every non-latest path serves the same
    // current bytes. No production route/version logic is copied here.
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname.endsWith('latest.json')) {
      response.end(encodeJsonValue({...served.manifest, files: served.manifest.files.map(file => ({...file}))}));
    } else response.end(served.bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address(); assert.ok(address !== null && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/models/docling/latest.json`;
  const initial = await resources.install(endpoint);
  assert.equal(initial.installedVersion, 'v1');
  const [currentManifest, directory] = await resources.current();
  await verifyModelResources(directory, currentManifest);
  served = {manifest: manifest(Buffer.from('second'), 'v2'), bytes: Buffer.from('second')};
  const checked = await resources.check(endpoint);
  assert.notEqual(checked.installedIdentity, checked.availableIdentity);
  const updated = await resources.install(endpoint);
  assert.equal(updated.installedVersion, 'v2');
  served = {manifest: manifest(Buffer.from('third'), 'v3'), bytes: Buffer.from('bad!!')};
  await assert.rejects(resources.install(endpoint));
  const retained = await resources.status();
  assert.equal(retained.state, 'failed');
  assert.equal(retained.installedIdentity, updated.installedIdentity);
  assert.equal(retained.installedVersion, 'v2');
});
