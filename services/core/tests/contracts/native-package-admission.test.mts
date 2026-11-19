import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {literatureFixture, fixture as writingFixture, readManifest, array} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {writeManifest} from '../original/runtime-plugins/native/catalog-package-original-fixture.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {accept, acceptPdfImport, acceptBibtex} from '../../src/runtime-plugins/native/package.mts';

async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected rejection');}

test('Native admission waits for the same asynchronous frozen package lookup before validating it', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed')), lookup = f.catalog.package.bind(f.catalog);
  let release: (() => void) | undefined, settled = false, calls = 0;
  const ready = new Promise<void>(resolve => {release = resolve;});
  t.mock.method(f.catalog, 'package', async (key: string) => {calls++; await ready; return lookup(key);});
  const pending = accept(f.catalog, f.key, NativeProfile.NoteTraceDecision).then(value => {settled = true; return value;});
  try {await Promise.resolve(); assert.equal(calls, 1); assert.equal(settled, false);} finally {release?.();}
  const selected = await pending; assert.equal(selected.packageKey, f.key); assert.equal(settled, true);
});

for (const code of ['runtime_plugin_package_unknown', 'runtime_plugin_package_key_invalid']) test(`asynchronous ${code} retains the original package-unavailable mapping`, async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed'));
  const failure = RuntimePluginError.new(code, 'safe catalog failure');
  const result = Promise.reject(failure); void result.catch(() => undefined);
  t.mock.method(f.catalog, 'package', () => result);
  const error = await rejected(() => accept(f.catalog, f.key, NativeProfile.NoteTraceDecision));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'plugin_host_package_unavailable');
  assert.equal(error.packageKey, f.key); assert.equal(error.pluginId, 'literature_library');
});

test('asynchronous unexpected catalog failure preserves its original identity', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed')), original = Symbol('original catalog unwind');
  const result = Promise.reject(original); void result.catch(() => undefined);
  t.mock.method(f.catalog, 'package', () => result);
  assert.equal(await rejected(() => accept(f.catalog, f.key, NativeProfile.NoteTraceDecision)), original);
});

test('asynchronous changed-resource failure is reported before Native profile validation', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed'));
  await writeFile(path.join(f.root.path, 'writing/manifest.json'), 'changed after discovery');
  const error = await rejected(() => accept(f.catalog, f.key, NativeProfile.NoteTraceDecision));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'runtime_plugin_resource_changed'); assert.equal(error.packageKey, f.key);
});

test('nested PDF and BibTeX capability admission awaits the same real catalog and does not grant missing SQL', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed'));
  const manifest = await readManifest(path.join(f.root.path, 'writing/manifest.json'));
  for (const id of ['literature.attachments', 'literature.pdf-import', 'literature.import-jobs', 'literature.catalog-read', 'literature.catalog-save']) array(manifest.provides ?? null).push({id, version: 1n});
  const key = await writeManifest(f.root, f.catalog, manifest);
  assert.equal((await acceptPdfImport(f.catalog, key)).packageKey, key); assert.equal((await acceptBibtex(f.catalog, key)).packageKey, key);
  await assert.rejects(f.catalog.resource(key, 'data/pdf-import-create-header.v1.sql'), error => error instanceof RuntimePluginError && error.code === 'runtime_plugin_resource_unknown');
});

test('the writing profile awaits its actual frozen package without acquiring execution authority', async t => {
  const f = await writingFixture(t, Buffer.from('synthetic writing host bytes; never executed'));
  const selected = await accept(f.catalog, f.key, NativeProfile.WritingPreview); assert.equal(selected.packageKey, f.key);
  const denied = await rejected(() => accept(f.catalog, f.key, NativeProfile.NoteTraceDecision));
  assert.ok(denied instanceof NativeHostError); assert.equal(denied.code, 'plugin_host_profile_unsupported');
});
