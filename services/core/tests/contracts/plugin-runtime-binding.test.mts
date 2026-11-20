import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {bufferDirectory} from '../../src/runtime/buffer-directory.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {ManagedPluginListingSerde} from '../../src/runtime-plugins/management.mts';
import {StagingSession} from '../../src/runtime-plugins/native/staging.mts';
import {TempDir} from '../original/runtime-plugins/native/package-original-fixture.mts';

async function packageDirectory(parent: string): Promise<string> {
  const directory = join(parent, 'source');
  await mkdir(directory);
  await writeFile(join(directory, 'index.js'), 'export {};');
  await writeFile(join(directory, 'manifest.json'), encodeJsonValue({
    formatVersion: 1n, id: 'notes', version: '0.1.0', apiVersion: 1n,
    entry: 'index.js', styles: [], uiRuntime: 'react@19.2.8/react-dom@19.2.8',
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []},
  }));
  return directory;
}

test('streamed directory names retain real POSIX bytes and entry types', async () => {
  await using temporary = await TempDir.create();
  const raw = Buffer.from('原始-🙂');
  const absolute = Buffer.concat([Buffer.from(temporary.path + '/'), raw]);
  await writeFile(absolute, 'synthetic bytes');
  await writeFile(join(temporary.path, '研究.txt'), 'synthetic Unicode');
  const entries = [];
  for await (const entry of bufferDirectory(temporary.path)) entries.push(entry);
  assert.equal(entries.length, 2);
  assert.ok(entries.every(entry => Buffer.isBuffer(entry.name) && entry.isFile()));
  assert.ok(entries.some(entry => entry.name.equals(raw)));
  assert.ok(entries.some(entry => entry.name.equals(Buffer.from('研究.txt'))));
  assert.equal(await readFile(absolute, 'utf8'), 'synthetic bytes');
  const iterator = bufferDirectory(temporary.path);
  assert.equal((await iterator.next()).done, false);
  await iterator.return(undefined);
  assert.equal((await iterator.next()).done, true);
});

test('managed diagnostics serialize the original resource and package identity', async () => {
  await using temporary = await TempDir.create();
  const source = await packageDirectory(temporary.path), root = join(temporary.path, 'managed');
  await using catalog = new RuntimePluginCatalog(null);
  await catalog.attachManagedRoot(root);
  const installed = await catalog.installManagedPlugin(source, (await catalog.managedPlugins()).revision);
  await rm(join(root, 'packages', installed.packageKey, 'index.js'));
  const listing = await catalog.managedPlugins(), row = listing.plugins[0];
  assert.ok(row?.diagnostic);
  assert.equal(row.diagnostic.code, 'runtime_plugin_resource_missing');
  assert.equal(row.diagnostic.resource, 'index.js');
  assert.equal(row.diagnostic.packageKey, installed.packageKey);
  const encoded = decodeJsonValue(ManagedPluginListingSerde.encode(listing));
  assert.ok(isJsonObject(encoded) && Array.isArray(encoded.plugins));
  const value = encoded.plugins[0];
  assert.ok(value !== undefined && isJsonObject(value) && value.diagnostic !== undefined && isJsonObject(value.diagnostic));
  assert.equal(value.diagnostic.resource, 'index.js');
  assert.equal(value.diagnostic.packageKey, installed.packageKey);
  assert.equal(Buffer.from(ManagedPluginListingSerde.encode(listing)).includes(Buffer.from(temporary.path)), false);
});

test('catalog clones retain actual installed leases until the final owner closes', async () => {
  await using temporary = await TempDir.create();
  const source = await packageDirectory(temporary.path), root = join(temporary.path, 'managed');
  let key: string;
  {
    await using seed = new RuntimePluginCatalog(null);
    await seed.attachManagedRoot(root);
    key = (await seed.installManagedPlugin(source, (await seed.managedPlugins()).revision)).packageKey;
    await seed.setManagedPlugin('notes', true, false, (await seed.managedPlugins()).revision);
  }
  await using first = new RuntimePluginCatalog(null);
  await first.attachManagedRoot(root);
  await first.discover();
  const clone = first.clone();
  try {
    await first.setManagedPlugin('notes', false, true, (await first.managedPlugins()).revision);
    await first[Symbol.asyncDispose]();
    await first[Symbol.asyncDispose]();
    await using whileHeld = new RuntimePluginCatalog(null);
    await whileHeld.attachManagedRoot(root);
    assert.equal((await whileHeld.discover()).packages.length, 0);
    assert.equal(Buffer.from((await clone.resource(key, 'index.js')).bytes).toString(), 'export {};');
  } finally {await clone[Symbol.asyncDispose]();}
  await using reopened = new RuntimePluginCatalog(null);
  await reopened.attachManagedRoot(root);
  assert.equal((await reopened.discover()).packages.length, 0);
  await assert.rejects(stat(join(root, 'packages', key)), {code: 'ENOENT'});
});

test('a staging lease keeps the physical owner locked after its first handle closes', async () => {
  await using temporary = await TempDir.create();
  const owner = await StagingSession.openIn(temporary.path), location = owner.path();
  await using retained = owner.retain();
  await owner[Symbol.asyncDispose]();
  await owner[Symbol.asyncDispose]();
  await using concurrent = await StagingSession.openIn(temporary.path);
  await retained.validate();
  assert.ok((await stat(location)).isDirectory());
  await retained[Symbol.asyncDispose]();
  await assert.rejects(stat(location), {code: 'ENOENT'});
});
