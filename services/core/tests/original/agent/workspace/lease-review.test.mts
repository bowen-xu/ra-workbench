// Complete original workspace/lease/tests/review.rs, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Fixture, fs, path, manifest, input, error} from './lease-fixture.mts';
test('reads_exact_text_versions_and_distinguishes_absent_empty_and_binary', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'sections/main.tex'), 'new text');
  const change = (await lease.changes())[0]; assert.ok(change !== undefined); const content = await lease.changeContent(change); assert.deepEqual(content.before, {kind: 'Text', text: 'user buffer'}); assert.deepEqual(content.after, {kind: 'Text', text: 'new text'});
  await fs.writeFile(path.join(work, 'sections/main.tex'), 'later text'); await assert.rejects(lease.changeContent(change), error('Conflict'));
  await fs.writeFile(path.join(work, 'empty.tex'), Buffer.alloc(0)); await fs.writeFile(path.join(work, 'binary.dat'), Buffer.from([255, 0]));
  for (const change of await lease.changes()) {const content = await lease.changeContent(change); if (change.path === 'empty.tex') {assert.equal(content.before, null); assert.deepEqual(content.after, {kind: 'Text', text: ''});} else if (change.path === 'binary.dat') {assert.equal(content.before, null); assert.deepEqual(content.after, {kind: 'Binary'});}}
  await fs.unlink(path.join(work, 'sections/main.tex')); const deleted = (await lease.changes()).find(change => change.path === 'sections/main.tex'); assert.ok(deleted !== undefined); assert.equal((await lease.changeContent(deleted)).after, null);
});
test('refuses_links_and_forged_inventory_and_reports_oversized_text_without_truncation', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'large.tex'), Buffer.alloc(1024 * 1024 + 1, 120));
  const change = (await lease.changes())[0]; assert.ok(change !== undefined); assert.deepEqual((await lease.changeContent(change)).after, {kind: 'TooLarge'});
  const forged = {...change, path: '../outside'}; await assert.rejects(lease.changeContent(forged), error('Conflict')); await fs.unlink(path.join(work, 'large.tex')); await fs.symlink(temp.join('outside'), path.join(work, 'large.tex')); await assert.rejects(lease.changeContent(forged));
});
