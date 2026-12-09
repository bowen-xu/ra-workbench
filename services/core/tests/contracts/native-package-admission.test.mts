import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {fixture, literatureFixture, fixture as writingFixture, readManifest, array, combinedManifest, object, writeCombinedFiles} from '../original/runtime-plugins/native/package-original-fixture.mts';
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
  const pending = accept(f.catalog, f.key, NativeProfile.SourceTrace).then(value => {settled = true; return value;});
  try {await Promise.resolve(); assert.equal(calls, 1); assert.equal(settled, false);} finally {release?.();}
  const selected = await pending; assert.equal(selected.packageKey, f.key); assert.equal(settled, true);
});

for (const code of ['runtime_plugin_package_unknown', 'runtime_plugin_package_key_invalid']) test(`asynchronous ${code} retains the original package-unavailable mapping`, async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed'));
  const failure = RuntimePluginError.new(code, 'safe catalog failure');
  const result = Promise.reject(failure); void result.catch(() => undefined);
  t.mock.method(f.catalog, 'package', () => result);
  const error = await rejected(() => accept(f.catalog, f.key, NativeProfile.SourceTrace));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'plugin_host_package_unavailable');
  assert.equal(error.packageKey, f.key); assert.equal(error.pluginId, NativeProfile.pluginId(NativeProfile.SourceTrace));
});

test('asynchronous unexpected catalog failure preserves its original identity', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed')), original = Symbol('original catalog unwind');
  const result = Promise.reject(original); void result.catch(() => undefined);
  t.mock.method(f.catalog, 'package', () => result);
  assert.equal(await rejected(() => accept(f.catalog, f.key, NativeProfile.SourceTrace)), original);
});

test('asynchronous changed-resource failure is reported before Native profile validation', async t => {
  const f = await literatureFixture(t, Buffer.from('synthetic host bytes; never executed'));
  await writeFile(path.join(f.root.path, 'writing/manifest.json'), 'changed after discovery');
  const error = await rejected(() => accept(f.catalog, f.key, NativeProfile.SourceTrace));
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
  const selected = await accept(f.catalog, f.key, NativeProfile.Preview); assert.equal(selected.packageKey, f.key);
  const denied = await rejected(() => accept(f.catalog, f.key, NativeProfile.SourceTrace));
  assert.ok(denied instanceof NativeHostError); assert.equal(denied.code, 'plugin_host_profile_unsupported');
});

test('a combined package of format 3 that declares an agent section is admitted by the profile of its role', async t => {
  // The packages built since 2026-12-04 carry an `agent` section beside their backend and data declaration.
  // Admission carries all three unread; until it learned `agent` it refused both packages as
  // `plugin_host_profile_unsupported`, which ended every preparation of a session over them.
  const source = await fixture(t, Buffer.from('synthetic host bytes; never executed'));
  const base = await readManifest(path.join(source.root.path, 'writing/manifest.json'));
  // The build resources a format 3 package declares must exist when the catalog discovers it.
  await writeCombinedFiles(source.root);
  await mkdir(path.join(source.root.path, 'writing/backend')); await writeFile(path.join(source.root.path, 'writing/backend/main.js'), 'export {};');
  for (const role of ['source', 'project'] as const) {
    const manifest = combinedManifest(base);
    manifest.formatVersion = 3n; manifest.id = role === 'source' ? 'source_fixture' : 'project_fixture';
    manifest.native = {...object(manifest.native), role, protocolVersion: 2n};
    manifest.backend = {protocolVersion: 1n, entry: 'backend/main.js'}; manifest.data = {formatVersion: 1n};
    manifest.agent = {contextSources: [{kind: 'sampleFile', operation: 'read_sample'}],
      submissionKinds: [{kind: 'sample', instructions: 'Synthetic assistant.\n\n', check: 'check_sample'}]};
    const key = await writeManifest(source.root, source.catalog, manifest);
    const profile = role === 'source' ? NativeProfile.SourceTrace : NativeProfile.ProjectFiles;
    assert.equal((await accept(source.catalog, key, profile)).packageKey, key, `the ${role} package with an agent section is refused`);
    // The other role still refuses it, as before.
    const other = role === 'source' ? NativeProfile.ProjectFiles : NativeProfile.SourceTrace;
    const denied = await rejected(() => accept(source.catalog, key, other));
    assert.ok(denied instanceof NativeHostError); assert.equal(denied.code, 'plugin_host_profile_unsupported');
  }
});

test('a formatVersion 3 combined source package requires source.* frontend capabilities while permitting extra backend capabilities', async t => {
  const source = await fixture(t, Buffer.from('synthetic host bytes; never executed'));
  const base = await readManifest(path.join(source.root.path, 'writing/manifest.json'));
  await writeCombinedFiles(source.root);
  await mkdir(path.join(source.root.path, 'writing/backend'));
  await writeFile(path.join(source.root.path, 'writing/backend/main.js'), 'export {};');
  const validManifest = () => {
    const manifest = combinedManifest(base);
    manifest.formatVersion = 3n;
    manifest.id = 'source_fixture';
    manifest.native = {...object(manifest.native), role: 'source', protocolVersion: 2n};
    manifest.backend = {protocolVersion: 1n, entry: 'backend/main.js'};
    manifest.data = {formatVersion: 1n};
    array(manifest.provides).push({id: 'sample.extra-backend', version: 1n});
    return manifest;
  };
  const admittedKey = await writeManifest(source.root, source.catalog, validManifest());
  assert.equal((await accept(source.catalog, admittedKey, NativeProfile.SourceTrace)).packageKey, admittedKey);

  for (const mutate of [
    (m: Record<string, JsonValue>) => {m.provides = array(m.provides).filter(item => object(item).id !== 'source.catalog');},
    (m: Record<string, JsonValue>) => {m.provides = array(m.provides).filter(item => object(item).id !== 'source.citations');},
    (m: Record<string, JsonValue>) => {array(m.provides).push({id: 'sample.extra-backend', version: 1n});},
    (m: Record<string, JsonValue>) => {object(array(m.provides).find(item => object(item).id === 'sample.extra-backend')).version = 2n;},
  ]) {
    const invalid = validManifest();
    mutate(invalid);
    const rejectedKey = await writeManifest(source.root, source.catalog, invalid);
    const denied = await rejected(() => accept(source.catalog, rejectedKey, NativeProfile.SourceTrace));
    assert.ok(denied instanceof NativeHostError);
    assert.equal(denied.code, 'plugin_host_profile_unsupported');
  }
});
