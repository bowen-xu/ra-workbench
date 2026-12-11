import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLibrary, requiredEngineModulePath, scheduleEngineIdleWarmup, validateRequiredEngine } from './semantic-engine-store.mts';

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
  await assert.rejects(validateRequiredEngine(join(root, 'services/core/index.mjs')), { kind: 'EngineLoad' });
});
test('startup validation checks package presence without importing native module', async t => {
  const root = await mkdtemp(join(tmpdir(), 'semantic-fast-check-')); t.after(() => rm(root, { recursive: true, force: true }));
  const moduleDir = join(root, 'node_modules', '@lancedb/lancedb'); await mkdir(moduleDir, { recursive: true });
  await writeFile(join(moduleDir, 'package.json'), JSON.stringify({ name: '@lancedb/lancedb', type: 'module', exports: './index.js' }));
  // Throws on import if eagerly evaluated; presence validation must succeed without importing it.
  await writeFile(join(moduleDir, 'index.js'), 'throw new Error("should not import during startup validation");\n');
  await validateRequiredEngine(join(root, 'services/core/index.mjs'));
});
test('idle warmup handle disposes cleanly before timer fires', async () => {
  let reported = false;
  const handle = scheduleEngineIdleWarmup(() => { reported = true; }, 60_000);
  await handle[Symbol.asyncDispose]();
  assert.equal(reported, false);
});
