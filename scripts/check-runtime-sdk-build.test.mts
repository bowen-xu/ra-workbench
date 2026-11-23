import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {checkRuntimeSdkBuild} from './check-runtime-sdk-build.mts';

async function fixture(context: TestContext, source: string, exports = ['default', 'NotesClient']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ra-runtime-sdk-check-'));
  context.after(async () => {await fs.rm(root, {recursive: true, force: true});});
  const core = path.join(root, 'core'), plugin = path.join(root, 'plugin');
  await fs.mkdir(path.join(core, 'sdk/v1'), {recursive: true});
  await fs.mkdir(plugin, {recursive: true});
  await fs.writeFile(path.join(core, 'runtime-sdk.json'), JSON.stringify({
    facadeBuild: 'same-core-multi-entry', modules: ['src/core/NotesClient.ts'],
    owners: [{module: 'src/core/NotesClient.ts', chunks: ['notes.js']}, {module: 'node_modules/react/index.js', chunks: ['react.js']}],
    facades: [{fileName: 'sdk/v1/notes.js', exports}],
  }));
  await fs.writeFile(path.join(core, 'workbench-composition.json'), '{"plugins":[]}');
  await fs.writeFile(path.join(core, 'sdk/v1/notes.js'), 'export const NotesClient = {};');
  await fs.writeFile(path.join(plugin, 'entry.js'), source);
  return {root, core, plugin};
}

test('TS7 program reads actual JS imports, aliases and defaults without counting text in comments', async context => {
  const {core, plugin} = await fixture(context, '// import {Fake} from "/sdk/v1/missing.js";\nimport Client, {NotesClient as Bound} from "/sdk/v1/notes.js";\nconst text = \'import {Fake} from "/sdk/v1/missing.js"\';');
  const result = await checkRuntimeSdkBuild(core, plugin);
  assert.deepEqual(result.required, [{url: '/sdk/v1/notes.js', names: ['default', 'NotesClient']}]);
  assert.equal(result.actualNamedImports, 2);
});

test('missing actual named exports retain the original actionable diagnostic', async context => {
  const {core, plugin} = await fixture(context, 'import {Missing as Local} from "/sdk/v1/notes.js";');
  await assert.rejects(checkRuntimeSdkBuild(core, plugin), {message: '/sdk/v1/notes.js is missing actual plugin import Missing'});
});

test('an entry containing only import-like text is rejected as an empty constructed fixture', async context => {
  const {core, plugin} = await fixture(context, 'const text = \'import {NotesClient} from "/sdk/v1/notes.js"\';');
  await assert.rejects(checkRuntimeSdkBuild(core, plugin), {message: 'Read the actual constructed plugin entry, not an empty fixture'});
});
