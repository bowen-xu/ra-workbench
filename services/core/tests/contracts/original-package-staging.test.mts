import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {test} from 'node:test';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {literatureFixture} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {stagePackageFor} from '../original/runtime-plugins/native/package-staging-original-node.mts';

test('unlaunched package stages keep one live session and release their physical owners at the test boundary', async t => {
  const paths: string[] = [];
  await t.test('owned scope', async scope => {
    const {catalog, key} = await literatureFixture(scope, Buffer.from('never executed'));
    const first = await stagePackageFor(scope, catalog, key, NativeProfile.NoteTraceDecision);
    const second = await stagePackageFor(scope, catalog, key, NativeProfile.NoteTraceDecision);
    assert.equal(first.session.path(), second.session.path());
    assert.notEqual(first.directory.path(), second.directory.path());
    assert.ok(first.inputDirectory); assert.ok(second.inputDirectory);
    paths.push(first.directory.path(), first.inputDirectory.path(), second.directory.path(),
      second.inputDirectory.path(), first.session.path());
    for (const path of paths) await access(path);
    await first.session.validate(); await second.session.validate();
  });
  assert.equal(paths.length, 5);
  for (const path of paths) await assert.rejects(access(path), {code: 'ENOENT'});
});
