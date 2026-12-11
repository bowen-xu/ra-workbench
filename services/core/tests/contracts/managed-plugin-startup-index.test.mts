import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';

async function writeSamplePackage(dir: string, id: string, entryCode = 'export function activate() {}\n'): Promise<void> {
  await mkdir(dir, {recursive: true});
  await writeFile(join(dir, 'entry.js'), entryCode);
  await writeFile(join(dir, 'style.css'), '/* style */\n');
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    formatVersion: 1,
    id,
    version: '1.0.0',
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

test('startup-index.json speeds up subsequent startups, rejects tampered index, and still verifies files on load', async t => {
  const parent = resolve('.tmp/startup-index-test');
  await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-'));
  t.after(async () => {await rm(root, {recursive: true, force: true});});

  const source = join(root, 'src-pkg');
  const managedRoot = join(root, 'managed');
  await writeSamplePackage(source, 'demo_index_plugin');

  // 1. Install and enable the plugin in managed storage.
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      const initial = await catalog.managedPlugins();
      await catalog.installManagedPlugin(source, initial.revision);
      const afterInstall = await catalog.managedPlugins();
      await catalog.enableManagedPlugin('demo_index_plugin', afterInstall.revision);
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }

  // 2. First startup after enable: no startup-index.json yet; full scan writes it.
  let packageKey: string;
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      const {listing, complete} = await catalog.discoverSelection();
      assert.equal(complete, true);
      assert.equal(listing.packages.length, 1);
      packageKey = listing.packages[0]!.packageKey;
      assert.equal((listing.packages[0]!.manifest as Record<string, unknown>).formatVersion, 1n);
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }
  const indexPath = join(managedRoot, 'startup-index.json');
  const indexStat = await stat(indexPath);
  assert.ok(indexStat.size > 0, 'startup-index.json should be written after full scan');

  // 3. Second startup: reads from startup-index.json and serves verified resources.
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      const {listing, complete} = await catalog.discoverSelection();
      assert.equal(complete, true);
      assert.equal(listing.packages[0]!.packageKey, packageKey);
      assert.equal((listing.packages[0]!.manifest as Record<string, unknown>).formatVersion, 1n);
      const resource = await catalog.resource(packageKey, 'entry.js');
      assert.equal(new TextDecoder().decode(resource.bytes), 'export function activate() {}\n');
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }

  // 4. Tampering entry.js on disk is STILL rejected in real time when loaded,
  // even when startup-index.json is warm.
  const installedEntry = join(managedRoot, 'packages', packageKey, 'entry.js');
  const originalEntry = await readFile(installedEntry);
  await writeFile(installedEntry, 'export function activate() { /* hacked */ }\n');
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      await catalog.discoverSelection();
      await assert.rejects(
        () => catalog.resource(packageKey, 'entry.js'),
        (cause: unknown) => cause instanceof Error && 'code' in cause && (cause as {code: unknown}).code === 'runtime_plugin_resource_changed',
      );
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }

  // 5. Tampering BOTH entry.js AND startup-index.json (to fake entry.js's sha256)
  // fails Merkle packageKey verification -> falls back to full scan -> rejects package.
  const indexObj = JSON.parse(await readFile(indexPath, 'utf8')) as {
    packages: Record<string, {files: Record<string, {sha256: string}>}>;
  };
  const {createHash} = await import('node:crypto');
  indexObj.packages[packageKey]!.files['entry.js']!.sha256 = createHash('sha256').update(await readFile(installedEntry)).digest('hex');
  await writeFile(indexPath, JSON.stringify(indexObj));
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      const {listing, complete} = await catalog.discoverSelection();
      assert.equal(complete, false, 'tampered index + file must fail full-scan fallback');
      assert.equal(listing.packages.length, 0);
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }

  // 6. Restore original file and verify mutating registry invalidates startup-index.json.
  await writeFile(installedEntry, originalEntry);
  {
    const catalog = await openManagedCatalog(managedRoot);
    try {
      const current = await catalog.managedPlugins();
      await catalog.setManagedPlugin('demo_index_plugin', false, false, current.revision);
    } finally {
      await catalog[Symbol.asyncDispose]();
    }
  }
  await assert.rejects(() => stat(indexPath), {code: 'ENOENT'});
});
