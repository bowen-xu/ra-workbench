/** Complete two original codex_model_catalog/versions.rs inline cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CLIENT_VERSION} from '../../../../src/ai/codex-model-catalog/index.mts';
import {decodeRelease, defaultVersions, merge, readVersions, MAX_VERSIONS} from '../../../../src/ai/codex-model-catalog/versions.mts';
import {writeJson} from '../../../../src/ai/codex-model-catalog/cache.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

test('release_discovery_preserves_selection_and_runtime_and_rejects_non_stable_data', () => {
  const latest = decodeRelease(Buffer.from('{"tag_name":"rust-v0.200.0","draft":false,"prerelease":false}'));
  const value = defaultVersions(); merge(value, latest);
  assert.equal(value.selectedVersion, CLIENT_VERSION); assert.equal(value.runtimeVersion, CLIENT_VERSION);
  assert.deepEqual(value.availableVersions, ['0.200.0', CLIENT_VERSION]);
  for (const tag of ['rust-v0.200.0-alpha.1', 'v0.200.0', 'rust-v00.2.0', 'rust-v1.2']) {
    assert.throws(() => decodeRelease(Buffer.from(encodeJsonValue({tag_name: tag, draft: false, prerelease: false}))));
  }
  assert.throws(() => decodeRelease(Buffer.from('{"tag_name":"rust-v0.200.0","draft":false,"prerelease":true}')));
});

test('preferences_reopen_and_bound_history_without_losing_selection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-versions-original-')); t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, 'versions.json'), value = await readVersions(path);
  merge(value, '0.160.0'); value.selectedVersion = '0.160.0';
  for (let patch = 0; patch < 30; patch++) merge(value, `1.0.${patch}`);
  assert.equal(value.availableVersions.length, MAX_VERSIONS);
  await writeJson(path, value); const loaded = await readVersions(path);
  assert.equal(loaded.selectedVersion, '0.160.0'); assert.equal(loaded.runtimeVersion, CLIENT_VERSION);
  await writeFile(path, 'broken'); await assert.rejects(readVersions(path));
});
