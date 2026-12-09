import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fixture as catalogFixture} from '../original/runtime-plugins/general-original/fixture.mts';

test('original discovery count follows real failed scans and shared clone state', async () => {
  await using fixture = await catalogFixture();
  await using clone = fixture.catalog.clone();
  assert.equal(clone.discoveryCount, 1n);
  await writeFile(path.join(fixture.directory, 'manifest.json'), '{synthetic invalid manifest');
  await assert.rejects(clone.discover()); assert.equal(fixture.catalog.discoveryCount, 2n);
  await assert.rejects(clone.discover()); assert.equal(fixture.catalog.discoveryCount, 3n);
  await assert.rejects(clone.package(fixture.key)); assert.equal(fixture.catalog.discoveryCount, 3n);
});
