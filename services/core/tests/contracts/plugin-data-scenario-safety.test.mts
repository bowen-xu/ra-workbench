import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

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
