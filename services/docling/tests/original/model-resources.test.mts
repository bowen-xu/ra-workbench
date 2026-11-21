/** Original resources.rs subprocess boundary, not an in-process substitute. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {REQUIRED_FILES, SOURCE_ENGINE_COMMIT, SOURCE_ENGINE_VERSION, hashFile, modelDirectoryName} from '../../src/model-resources.mts';
import type {ModelFile, ModelManifest} from '../../src/model-resources.mts';

async function manifest(root: string): Promise<ModelManifest> {
  const files: ModelFile[] = [];
  for (const name of [...REQUIRED_FILES, 'licenses/NOTICE']) {
    const path = join(root, name);
    await mkdir(dirname(path), {recursive: true});
    await writeFile(path, Buffer.from('fixture'));
    const [sizeBytes, sha256] = await hashFile(path);
    files.push({path: name, sha256, sizeBytes});
  }
  return {schemaVersion: 1, engineVersion: SOURCE_ENGINE_VERSION, engineCommit: SOURCE_ENGINE_COMMIT,
    precision: 'fp32', version: 'test-1', files};
}

test('model_identity_matches_publication_tool', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-runtime-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const model = await manifest(root);
  const files = encodeJsonValue(model.files.map(file => ({path: file.path, sha256: file.sha256, sizeBytes: BigInt(file.sizeBytes)})));
  const output = spawnSync('node', ['--input-type=module', '-e',
    "import {modelBundleName} from './scripts/docling-models.mts'; console.log(modelBundleName(JSON.parse(process.argv[1])))", Buffer.from(files).toString('utf8')],
    {cwd: fileURLToPath(new URL('../../../../', import.meta.url))});
  assert.ifError(output.error);
  assert.equal(output.status, 0);
  assert.equal(modelDirectoryName(model), new TextDecoder('utf-8', {fatal: true}).decode(output.stdout).trim());
});
