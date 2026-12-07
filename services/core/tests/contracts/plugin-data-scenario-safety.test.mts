import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createLegacyScenario, validateLegacyScenario} from '../acceptance/plugin-data-scenario-legacy.mts';
import type {ProjectionRuntime} from '../../src/notes/projection-functions.mts';

test('scenario payloads reject absolute and parent paths before opening a package', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ra-scenario-paths-'));
  const runner = fileURLToPath(new URL('../acceptance/plugin-data-scenario.mts', import.meta.url));
  try {
    for (const input of ['/private/synthetic', 'C:\\synthetic', 'C:synthetic', '\\\\server\\share',
      '../synthetic', 'folder/../synthetic', 'folder\\..\\synthetic', '~/synthetic', 'invalid\0path']) {
      const scenario = path.join(root, 'scenario.json');
      await writeFile(scenario, JSON.stringify({schemaVersion: 1, expectedMigration: 0,
        steps: [{name: 'synthetic', capability: 'example.read', operation: 'read', payload: {nested: [input]}}]}));
      const result = spawnSync(process.execPath, ['--experimental-transform-types', runner], {
        encoding: 'utf8', timeout: 30_000,
        env: {...process.env, RA_PLUGIN_PACKAGE: path.join(root, 'never-opened'), RA_PLUGIN_SCENARIO: scenario},
      });
      assert.equal(result.status, 1, input);
      assert.match(result.stderr, /Plugin scenario payload must use a temporary path placeholder/u, input);
      assert.doesNotMatch(result.stderr, /ENOENT/u, 'package must not be opened');
    }
  } finally {await rm(root, {recursive: true, force: true});}
});

test('legacy scenarios allow only bounded scalar rows in adopted tables before creating a database', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ra-scenario-legacy-safety-'));
  try {
    const valid = {version: 235, inserts: [{table: 'example_rows', values: {id: 'synthetic', amount: 1.5}}],
      updates: [{table: 'example_rows', key: {column: 'id', value: 'synthetic'}, values: {amount: 2}}]};
    assert.doesNotThrow(() => validateLegacyScenario(valid, ['example_rows']));
    for (const invalid of [
      {...valid, version: 999999},
      {...valid, inserts: [{table: 'other_rows', values: {id: 'x'}}]},
      {...valid, inserts: [{table: 'example_rows;drop table example_rows', values: {id: 'x'}}]},
      {...valid, inserts: [{table: 'example_rows', values: {'id) values (1);--': 'x'}}]},
      {...valid, inserts: [{table: 'example_rows', values: {id: {sql: 'x'}}}]},
      {...valid, inserts: Array.from({length: 257}, () => ({table: 'example_rows', values: {id: 'x'}}))},
      {...valid, updates: [{table: 'example_rows', key: {column: 'id', value: null}, values: {amount: 2}}]},
      {...valid, updates: [{table: 'example_rows', key: {column: 'id', value: 'x'}, values: {id: 'y'}}]},
      {...valid, sql: 'drop table example_rows'},
    ]) {
      assert.throws(() => validateLegacyScenario(invalid, ['example_rows']), /Invalid synthetic legacy/u);
      const target = path.join(root, 'not-created');
      await assert.rejects(createLegacyScenario(target, invalid as never, ['example_rows'], {} as ProjectionRuntime), /Invalid synthetic legacy/u);
      await assert.rejects(import('node:fs/promises').then(fs => fs.stat(target)), {code: 'ENOENT'});
    }
  } finally {await rm(root, {recursive: true, force: true});}
});
