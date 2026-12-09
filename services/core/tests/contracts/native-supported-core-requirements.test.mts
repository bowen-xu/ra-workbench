import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {accept} from '../../src/runtime-plugins/native/package.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {literatureFixture, readManifest, writeManifest, object, array, combinedManifest, writeCombinedFiles,
  discoverKey} from '../original/runtime-plugins/native/package-original-fixture.mts';

const additions = ['core.notes.guarded-page-actions', 'core.plugin-background-work', 'core.plugin-file-results', 'core.plugin-model-transforms', 'core.plugin-transport.exact-json'];
const requirement = (id: string): JsonValue => ({id, version: 1n, provider: 'core'});

test('combined SourceTrace accepts each supported Core addition and every combination without losing its base', async t => {
  const {root, catalog} = await literatureFixture(t, Buffer.from('never executed'));
  const file = path.join(root.path, 'writing/manifest.json'), base = combinedManifest(await readManifest(file));
  await writeCombinedFiles(root);
  for (const kind of ['required', 'optional']) for (let mask = 0; mask < (1 << additions.length); mask++) {
    const manifest = structuredClone(base), selected = array(object(manifest.consumes)[kind]);
    for (const [index, id] of additions.entries()) if ((mask & (1 << index)) !== 0) selected.push(requirement(id));
    await writeManifest(file, manifest);
    await accept(catalog, await discoverKey(catalog), NativeProfile.SourceTrace);
  }
});

test('optional additions keep their original base and cannot repeat a required capability', async t => {
  const {root, catalog} = await literatureFixture(t, Buffer.from('never executed'));
  const file = path.join(root.path, 'writing/manifest.json'), base = combinedManifest(await readManifest(file));
  array(object(base.consumes).optional).push(...additions.map(requirement));
  await writeCombinedFiles(root);
  const cases: ((manifest: Record<string, JsonValue>) => void)[] = [
    manifest => {array(object(manifest.consumes).optional).push(requirement('core.unknown-native-power'));},
    manifest => {const values = array(object(manifest.consumes).optional); values.splice(values.findIndex(value => object(value).id === 'core.agent.skills'), 1);},
    manifest => {array(object(manifest.consumes).optional).push(requirement(additions[0]!));},
    ...additions.flatMap(id => [
      (manifest: Record<string, JsonValue>) => {array(object(manifest.consumes).required).push(requirement(id));},
      (manifest: Record<string, JsonValue>) => {object(array(object(manifest.consumes).optional).find(value => object(value).id === id)!).version = 2n;},
      (manifest: Record<string, JsonValue>) => {object(array(object(manifest.consumes).optional).find(value => object(value).id === id)!).provider = 'another-provider';},
    ]),
  ];
  for (const mutate of cases) {
    const manifest = structuredClone(base); mutate(manifest); await writeManifest(file, manifest);
    await assert.rejects(accept(catalog, await discoverKey(catalog), NativeProfile.SourceTrace), {code: 'plugin_host_profile_unsupported'});
  }
});

test('combined SourceTrace still rejects unknown, missing, repeated, misversioned or foreign Core requirements', async t => {
  const {root, catalog} = await literatureFixture(t, Buffer.from('never executed'));
  const file = path.join(root.path, 'writing/manifest.json'), base = combinedManifest(await readManifest(file));
  array(object(base.consumes).required).push(...additions.map(requirement));
  await writeCombinedFiles(root);
  const cases: ((required: JsonValue[]) => void)[] = [
    required => {required.push(requirement('core.unknown-native-power'));},
    required => {required.splice(required.findIndex(value => object(value).id === 'core.models'), 1);},
    required => {required.push(requirement('core.models'));},
    required => {required.push(requirement(additions[0]!));},
    ...additions.flatMap(id => [
      (required: JsonValue[]) => {object(required.find(value => object(value).id === id)!).version = 2n;},
      (required: JsonValue[]) => {object(required.find(value => object(value).id === id)!).provider = 'another-provider';},
    ]),
  ];
  for (const mutate of cases) {
    const manifest = structuredClone(base); mutate(array(object(manifest.consumes).required));
    await writeManifest(file, manifest);
    await assert.rejects(accept(catalog, await discoverKey(catalog), NativeProfile.SourceTrace), {code: 'plugin_host_profile_unsupported'});
  }
});

test('supported additions do not widen native-only SourceTrace requirements', async t => {
  const {root, catalog} = await literatureFixture(t, Buffer.from('never executed'));
  const file = path.join(root.path, 'writing/manifest.json'), base = await readManifest(file);
  await accept(catalog, await discoverKey(catalog), NativeProfile.SourceTrace);
  for (const id of additions) {
    const manifest = structuredClone(base); array(object(manifest.consumes).required).push(requirement(id));
    await writeManifest(file, manifest);
    await assert.rejects(accept(catalog, await discoverKey(catalog), NativeProfile.SourceTrace), {code: 'plugin_host_profile_unsupported'});
  }
});
