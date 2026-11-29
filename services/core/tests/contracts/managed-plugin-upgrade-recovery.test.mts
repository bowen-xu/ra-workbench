import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp, mkdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';

async function packageDirectory(root: string, version: string, marker: string): Promise<string> {
  const directory = join(root, `notes-${version}`); await mkdir(directory, {recursive: true});
  await writeFile(join(directory, 'index.js'), `export const marker = ${JSON.stringify(marker)};\n`);
  await writeFile(join(directory, 'manifest.json'), encodeCanonicalJsonValue({formatVersion: 1n, id: 'notes', version, apiVersion: 1n,
    entry: 'index.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8', dependencies: {required: [], optional: []},
    provides: [], consumes: {required: [], optional: []}}));
  return directory;
}
async function phaseChild(source: string, managed: string, phase: string): Promise<{code: number | null; signal: NodeJS.Signals | null}> {
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'managed-plugin-upgrade-child.mjs'), source, managed, phase], {stdio: 'ignore'});
  return await new Promise((resolve, reject) => {child.once('error', reject); child.once('exit', (code, signal) => resolve({code, signal}));});
}

test('an interrupted managed plugin upgrade recovers each durable boundary on cold reopen', async t => {
  const root = await mkdtemp(join(tmpdir(), 'managed-plugin-upgrade-recovery-')); t.after(() => rm(root, {recursive: true, force: true}));
  const sources = join(root, 'sources'); await mkdir(sources); const v1 = await packageDirectory(sources, '0.1.0', 'old'), v2 = await packageDirectory(sources, '0.2.0', 'new');
  const probe = new RuntimePluginCatalog(sources); const discovered = await probe.discover(); const newKey = discovered.packages.find(package_ => (package_.manifest as Record<string, unknown>).version === '0.2.0')?.packageKey; assert.ok(newKey); await probe[Symbol.asyncDispose]();
  for (const phase of ['staged', 'renamed', 'registry-committed'] as const) {
    const managed = join(root, phase); const seed = new RuntimePluginCatalog(null); await seed.attachManagedRoot(managed);
    const oldPackage = await seed.installManagedPlugin(v1, (await seed.managedPlugins()).revision), enabled = await seed.managedPlugins();
    await seed.setManagedPlugin('notes', true, false, enabled.revision); await seed[Symbol.asyncDispose]();
    const child = await phaseChild(v2, managed, phase); assert.equal(child.signal, 'SIGKILL', `upgrade child must be interrupted at ${phase}`); assert.equal(child.code, null);
    const reopened = new RuntimePluginCatalog(null); await reopened.attachManagedRoot(managed); const listing = await reopened.managedPlugins();
    const row = listing.plugins.find(item => (item.package.manifest as Record<string, unknown>).id === 'notes'); assert.ok(row);
    assert.equal(row.package.packageKey, phase === 'registry-committed' ? newKey : oldPackage.packageKey, `registry selection after ${phase}`);
    await assert.rejects(stat(join(managed, 'upgrade-journal.json')), {code: 'ENOENT'});
    await reopened[Symbol.asyncDispose]();
  }
});
