import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { modelBundleName } from '../../../scripts/docling-models.mts';
import { REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION, PARSER_REVISION, SERVICE_REVISION,
  decodeModelManifest, ModelManifestSerde, hashFile, modelIdentity, modelDirectoryName, executionIdentity, instanceDirectoryName, verifyModelResources } from './model-resources.mts';
import type { ModelManifest } from './model-resources.mts';

test('original manifest Serde preserves u64 before budget validation and refuses duplicate typed fields', () => {
  const wire = '{"schemaVersion":1,"engineVersion":"2.45.7","engineCommit":"a90192cd3096b5db26db928ded4d3f024d7e4ed4","precision":"fp32","version":"synthetic","files":[{"path":"layout_heron.onnx","sha256":"' + 'a'.repeat(64) + '","sizeBytes":18446744073709551615}]}';
  const parsed = ModelManifestSerde.decode(Buffer.from(wire));
  assert.equal(parsed.files[0]?.sizeBytes, 18446744073709551615n);
  assert.throws(() => decodeModelManifest(parsed), /invalid file entry/);
  assert.throws(() => ModelManifestSerde.decode(Buffer.from(wire.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'))));
  assert.throws(() => ModelManifestSerde.decode(Buffer.from(wire.replace('"schemaVersion":1', '"schemaVersion":1.0'))));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'docling-runtime-')); const files = [];
  for (const name of [...REQUIRED_FILES, 'licenses/NOTICE']) {
    const path = join(root, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'fixture');
    const [sizeBytes, sha256] = await hashFile(path); files.push({ path: name, sha256, sizeBytes });
  }
  const manifest: ModelManifest = { schemaVersion: 1, engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT,
    precision: 'fp32', version: 'test-1', files };
  return { root, manifest, close: () => rm(root, { recursive: true, force: true }) };
}
test('identity tracks content not version or file order', async t => {
  const f = await fixture(); t.after(f.close); await verifyModelResources(f.root, f.manifest); const identity = modelIdentity(f.manifest);
  f.manifest.version = 'test-2'; f.manifest.files.reverse(); assert.equal(modelIdentity(f.manifest), identity);
  const first = f.manifest.files[0]; assert.ok(first); first.sha256 = 'a'.repeat(64); assert.notEqual(modelIdentity(f.manifest), identity);
});
test('parser revision fences services and cache without changing model storage', async t => {
  const f = await fixture(); t.after(f.close); const model = modelIdentity(f.manifest), execution = executionIdentity(f.manifest);
  assert.notEqual(execution, model); assert.ok(!execution.includes('service=')); assert.equal(execution, `${model}:parser=${PARSER_REVISION}`);
  assert.notEqual(instanceDirectoryName(f.manifest), modelDirectoryName(f.manifest));
  assert.equal(instanceDirectoryName(f.manifest), `${modelDirectoryName(f.manifest)}-parser-${PARSER_REVISION}-service-${SERVICE_REVISION}`);
  await verifyModelResources(f.root, f.manifest);
});
test('rejects wrong precision missing resources and paths', async t => {
  const f = await fixture(); t.after(f.close); const original = f.manifest;
  const wrongPrecision = { ...structuredClone(original), precision: 'int8' }; assert.throws(() => decodeModelManifest(wrongPrecision));
  const missing = structuredClone(original); missing.files.pop(); assert.throws(() => decodeModelManifest(missing));
  const escape = structuredClone(original); const first = escape.files[0]; assert.ok(first); first.path = '../escape'; assert.throws(() => decodeModelManifest(escape));
  const duplicate = structuredClone(original); assert.ok(duplicate.files[0]); duplicate.files.push({ ...duplicate.files[0] }); assert.throws(() => decodeModelManifest(duplicate));
  await writeFile(join(f.root, REQUIRED_FILES[0] ?? ''), 'corrupt'); await assert.rejects(verifyModelResources(f.root, original));
});
test('model identity matches publication tool serialization', async t => {
  const f = await fixture(); t.after(f.close);
  assert.equal(modelDirectoryName(f.manifest), modelBundleName(f.manifest.files));
});
