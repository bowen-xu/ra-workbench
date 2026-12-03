import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

const script = `
import assert from 'node:assert/strict';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from './services/core/src/storage/app-store.mts';
import {Database} from './services/core/src/data-interface/database.mts';
import {Binding} from './services/core/src/runtime-plugins/project-files/context.mts';
const [root,mode] = process.argv.slice(1), sql = await sqlite3.open(':memory:');
try {
  const create = () => AppStore.forTestDatabase(Database.forCompatibilityFixture(sql), path.join(root,'store','objects'));
  if (mode === 'duplicate') await assert.rejects(create(), cause => cause instanceof assert.AssertionError && /unique/.test(cause.message));
  else {
    const store = await create(), binding = store.nativeWritingContext();
    if (mode === 'none') assert.equal(binding,null);
    else {
      assert.ok(binding instanceof Binding);
      assert.equal(typeof binding.prepareWorkspace,'function');
      const selected = await binding.catalog.package(binding.packageKey); assert.equal(selected.manifest.id,'project_fixture');
      await binding.service.shutdown(); await binding.catalog[Symbol.asyncDispose]();
    }
  }
} finally {await sql.close();}
`;
async function fixture(t: TestContext, count: number) {
  const parent = path.resolve('.tmp/tests/runtime-test-sources'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(path.join(parent, 'case-')), packages = path.join(root, 'packages'); await mkdir(packages);
  t.after(() => rm(root, {recursive: true, force: true}));
  for (let index = 0; index < count; index++) {
    const directory = path.join(packages, String(index)); await mkdir(directory);
     await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({formatVersion: 2, id: 'project_fixture', version: '0.1.0', apiVersion: 1,
       dependencies: {required: [], optional: []}, provides: [{id: 'writing.project-files', version: 1}],
       consumes: {required: [], optional: []}, entry: 'entry.mjs', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8',
       native: {role: 'project', protocolVersion: 2, os: process.platform === 'darwin' ? 'macos' : process.platform,
         arch: process.arch === 'arm64' ? 'aarch64' : 'x86_64', entry: 'entry.mjs'}}));
    await writeFile(path.join(directory, 'entry.mjs'), 'export {};\n');
  }
  return {root, packages};
}
for (const [mode, count] of [['none', 0], ['writing', 1], ['duplicate', 2]] as const) test(`original opt-in package fixture preserves ${mode} source selection`, async t => {
  const f = await fixture(t, count), env = {...process.env};
  delete env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES; delete env.RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE;
  if (mode !== 'none') env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES = f.packages;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script, f.root, mode], {env, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024});
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + result.stderr);
});
