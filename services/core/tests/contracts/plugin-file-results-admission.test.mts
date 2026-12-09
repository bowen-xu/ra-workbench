import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {fixture, writePackage} from './plugin-data-fixture.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';

test('file results require a versioned Core capability and admit valid packages on this host', async t => {
  const f = await fixture(t), directory = join(f.packages, 'file-result');
  await writePackage(directory, 'sample-file-result', [], {backendProtocolVersion: 2,
    statements: {list: ['read', 'select body from sample_file_result__notes', [], [['text', false]]]},
    operations: [['list_file', 'read', 'exact-json']]});
  const path = join(directory, 'manifest.json');
  const original = JSON.parse(await readFile(path, 'utf8')) as {
    backend?: {protocolVersion: number; entry: string}; consumes: {required: unknown[]; optional: unknown[]};
    data: {fileResults?: unknown[]; statements: {sha256: string}[]};
  };
  const declaration = {name: 'notes_file', capability: 'sample.storage', operation: 'list_file', statement: 'list'};
  const capability = {id: 'core.plugin-file-results', version: 1, provider: 'core'};
  const inspect = async (manifest: typeof original) => {
    await writeFile(path, JSON.stringify(manifest));
    const catalog = new RuntimePluginCatalog(f.packages);
    try {
      const listing = await catalog.discover(); assert.equal(listing.packages.length, 1);
      return await loadPluginData(catalog, listing.packages[0]!);
    } finally {await catalog[Symbol.asyncDispose]();}
  };
  const absent = await inspect(structuredClone(original));
  assert.ok(absent); assert.equal(Object.hasOwn(absent, 'fileResults'), false);
  const empty = structuredClone(original); empty.data.fileResults = [];
  const emptyData = await inspect(empty);
  assert.ok(emptyData); assert.deepEqual((emptyData as typeof emptyData & {fileResults?: unknown[]}).fileResults, []);
  for (const requirement of [undefined, {...capability, version: 2}, {...capability, provider: 'other'},
    {id: capability.id, version: 1}]) {
    const manifest = structuredClone(original); manifest.data.fileResults = [declaration];
    if (requirement) manifest.consumes.required.push(requirement);
    else manifest.consumes.optional.push(capability);
    await assert.rejects(inspect(manifest), {code: 'plugin_data_declaration_invalid'});
  }
  const protocol = structuredClone(original); protocol.data.fileResults = [declaration];
  protocol.consumes.required.push(capability); protocol.backend!.protocolVersion = 1;
  await assert.rejects(inspect(protocol), {code: 'plugin_data_declaration_invalid'});
  const missingBackend = structuredClone(original); missingBackend.data.fileResults = [declaration];
  missingBackend.consumes.required.push(capability); delete missingBackend.backend;
  // The catalog rejects a headless package without any entry before data loading.
  await assert.rejects(inspect(missingBackend), {code: 'runtime_plugin_entry_missing'});
  const admitted = structuredClone(original); admitted.data.fileResults = [declaration];
  admitted.consumes.required.push(capability);
  const loaded = await inspect(admitted);
  assert.ok(loaded); assert.deepEqual(loaded.fileResults, [declaration]);
  const tampered = structuredClone(original); tampered.data.fileResults = [declaration];
  tampered.consumes.required.push(capability);
  tampered.data.statements[0]!.sha256 = '0'.repeat(64);
  await assert.rejects(inspect(tampered), {code: 'runtime_plugin_data_digest_mismatch'});
});
