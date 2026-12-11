import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {RuntimePluginCatalog, RuntimePluginError} from '../../src/runtime-plugins/index.mts';

async function writeSamplePackage(dir: string, id: string): Promise<void> {
  await mkdir(dir, {recursive: true});
  await writeFile(join(dir, 'entry.js'), 'export function activate() {}\n');
  await writeFile(join(dir, 'style.css'), '/* exported style */\n');
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    formatVersion: 1,
    id,
    version: '1.2.3',
    apiVersion: 1,
    entry: 'entry.js',
    styles: ['style.css'],
    uiRuntime: 'react@19.2.8/react-dom@19.2.8',
    dependencies: {required: [], optional: []},
    provides: [],
    consumes: {required: [], optional: []},
  }));
}

async function openManagedCatalog(managedRoot: string): Promise<RuntimePluginCatalog> {
  const catalog = new RuntimePluginCatalog(null);
  await catalog.attachManagedRoot(managedRoot, {deferCollect: true});
  return catalog;
}

test('exportManagedPlugin packs a verified installed plugin into a re-importable .rax archive', async t => {
  const parent = resolve('.tmp/export-plugin-test');
  await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-'));
  t.after(async () => {await rm(root, {recursive: true, force: true});});

  const source = join(root, 'src-pkg');
  const managedRootA = join(root, 'managed-a');
  const managedRootB = join(root, 'managed-b');
  const exportedPath = join(root, 'out', 'demo_export_plugin-1.2.3.rax');
  await writeSamplePackage(source, 'demo_export_plugin');

  let originalKey = '';
  {
    const catalog = await openManagedCatalog(managedRootA);
    try {
      const initial = await catalog.managedPlugins();
      const installed = await catalog.installManagedPlugin(source, initial.revision);
      originalKey = installed.packageKey;

      const exported = await catalog.exportManagedPlugin('demo_export_plugin', exportedPath);
      assert.equal(exported.destination, resolve(exportedPath));
      assert.ok(exported.bytes > 0);
      const fileStat = await stat(exported.destination);
      assert.equal(fileStat.size, exported.bytes);

      await assert.rejects(
        () => catalog.exportManagedPlugin('missing_plugin', join(root, 'out', 'missing.rax')),
        (error: unknown) => error instanceof RuntimePluginError && error.code === 'plugin_not_installed',
      );
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }

  // Round-trip: import the exported .rax into a completely fresh managed catalog.
  {
    const catalog = await openManagedCatalog(managedRootB);
    try {
      const initial = await catalog.managedPlugins();
      const imported = await catalog.installManagedPlugin(exportedPath, initial.revision);
      assert.equal(imported.packageKey, originalKey);
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }
});
