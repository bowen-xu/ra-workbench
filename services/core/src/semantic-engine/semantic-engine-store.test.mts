import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLibrary, requiredEngineModulePath } from './semantic-engine-store.mts';

/** Original packaged/unbundled resolution tests follow the approved Node-API replacement. */
async function packageFixture(directory: string): Promise<string> {
  const module = join(directory, 'node_modules', '@lancedb/lancedb'); await mkdir(module, { recursive: true });
  await writeFile(join(module, 'package.json'), JSON.stringify({ name: '@lancedb/lancedb', type: 'module', exports: './index.js' }));
  await writeFile(join(module, 'index.js'), 'export const fixtureIdentity = "selected-semantic-package";\n');
  return join(module, 'index.js');
}
test('packaged debug app uses its bundled engine package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'semantic-package-')); t.after(() => rm(root, { recursive: true, force: true }));
  const resources = join(root, '.tmp', 'Research Assistant Dev.app', 'Contents', 'Resources', 'app');
  const expected = await realpath(await packageFixture(resources)); assert.equal(requiredEngineModulePath(join(resources, 'services/core/index.mjs')), expected);
});
test('unbundled debug executable does not claim a Frameworks path', async t => {
  const root = await mkdtemp(join(tmpdir(), 'semantic-package-')); t.after(() => rm(root, { recursive: true, force: true }));
  const expected = await realpath(await packageFixture(root)), actual = requiredEngineModulePath(join(root, 'services/core/src/index.mts'));
  assert.equal(actual, expected); assert.ok(!actual.includes('/Contents/Frameworks/'));
});
test('missing required native engine is a hard error', async t => {
  const root = await mkdtemp(join(tmpdir(), 'semantic-missing-')); t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(loadLibrary(join(root, 'missing-native-package.mjs')), { kind: 'EngineLoad' });
});
