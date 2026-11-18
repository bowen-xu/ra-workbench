// Eight original workspace/disk/tests/mutate.rs tests and original Unix cfg, c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Fixture, fs, bytes, version, randomUUID, error, digest, exists, mutateAvailable} from './disk-fixture.mts';
const options = {skip: !mutateAvailable};
test('replacement_rollback_never_overwrites_an_occupied_displacement_name', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const op = randomUUID(), before = version('original', false), after = version('replacement', false); await target.replace(op, before, bytes('replacement'), after);
  const displaced = f.join(`.agent-create-${op}-${digest('main.tex')}.rollback`);
  for (const data of [bytes('replacement'), bytes('unrelated bytes')]) {await fs.writeFile(displaced, data); await assert.rejects(target.rollbackReplaced(op, before, after)); assert.deepEqual(await fs.readFile(displaced), data); assert.deepEqual(await fs.readFile(path), bytes('replacement')); assert.deepEqual(await target.observePreserved(op), before);}
});
test('replacement_rollback_preserves_both_versions_and_refuses_later_edits', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const op = randomUUID(), before = version('original', false), after = version('replacement', true); await target.replace(op, before, bytes('replacement'), after);
  await fs.writeFile(path, 'user edit'); await assert.rejects(target.rollbackReplaced(op, before, after)); assert.deepEqual(await fs.readFile(path), bytes('user edit'));
  await fs.writeFile(path, 'replacement'); assert.deepEqual(await target.rollbackReplaced(op, before, after), before);
  const displaced = f.join(`.agent-create-${op}-${digest('main.tex')}.rollback`); assert.deepEqual(await fs.readFile(displaced), bytes('replacement')); assert.deepEqual(await fs.readFile(path), bytes('original'));
  assert.deepEqual(await target.rollbackReplaced(op, before, after), before); await fs.writeFile(path, 'later edit'); await assert.rejects(target.rollbackReplaced(op, before, after)); assert.deepEqual(await fs.readFile(path), bytes('later edit'));
});
test('replacement_rollback_resumes_after_displacement_or_before_publication', options, async () => {
  for (const published of [false, true]) {
    await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
    const op = randomUUID(), before = version('original', false), after = version('replacement', false);
    if (published) {await target.replace(op, before, bytes('replacement'), after); await fs.rename(path, f.join(`.agent-create-${op}-${digest('main.tex')}.rollback`));} else await target.remove(op, before);
    assert.deepEqual(await target.rollbackReplaced(op, before, after), before); assert.deepEqual(await fs.readFile(path), bytes('original'));
  }
});
test('replacement_preserves_original_and_cannot_overwrite_backup_on_retry', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const operation = randomUUID(), before = version('original', false), after = version('replacement', true);
  assert.deepEqual(await target.replace(operation, before, bytes('replacement'), after), after); assert.deepEqual(await target.observePreserved(operation), before); assert.deepEqual(await fs.readFile(path), bytes('replacement'));
  await assert.rejects(target.replace(operation, after, bytes('another'), version('another', false))); assert.deepEqual(await target.observePreserved(operation), before); assert.deepEqual(await fs.readFile(path), bytes('replacement'));
});
test('removal_can_be_restored_but_never_overwrites_a_new_user_file', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const operation = randomUUID(), before = version('original', false); await target.remove(operation, before); assert.equal(await exists(path), false); assert.deepEqual(await target.observePreserved(operation), before);
  await fs.writeFile(path, 'new user file'); await assert.rejects(target.restorePreserved(operation, before)); assert.deepEqual(await fs.readFile(path), bytes('new user file'));
  await fs.unlink(path); assert.deepEqual(await target.restorePreserved(operation, before), before); assert.deepEqual(await fs.readFile(path), bytes('original')); assert.equal(await target.observePreserved(operation), null);
});
test('stale_sources_and_invalid_replacement_bytes_do_not_move_original', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'user edit'); const target = await f.target('main.tex'), operation = randomUUID();
  await assert.rejects(target.remove(operation, version('old', false))); await assert.rejects(target.replace(operation, version('user edit', false), bytes('wrong'), version('expected', false)));
  assert.deepEqual(await fs.readFile(path), bytes('user edit')); assert.equal((await fs.readdir(f.root)).length, 1);
});
test('failed_publication_keeps_original_and_does_not_consume_old_staging_file', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const operation = randomUUID(), before = version('original', false), staging = f.join(target.temporaryName(operation)); await fs.writeFile(staging, 'interrupted attempt');
  await assert.rejects(target.replace(operation, before, bytes('new'), version('new', false)), error('RecoveryRequired')); assert.equal(await exists(path), false); assert.deepEqual(await target.observePreserved(operation), before);
  assert.deepEqual(await fs.readFile(staging), bytes('interrupted attempt')); assert.deepEqual(await target.restorePreserved(operation, before), before); assert.deepEqual(await fs.readFile(path), bytes('original')); assert.deepEqual(await fs.readFile(staging), bytes('interrupted attempt'));
});
test('changed_backup_cannot_be_restored_as_the_frozen_original', options, async () => {
  await using f = await Fixture.new(); const path = f.join('main.tex'); await fs.writeFile(path, 'original'); const target = await f.target('main.tex');
  const operation = randomUUID(), before = version('original', false); await target.remove(operation, before); const name = (await fs.readdir(f.root))[0]; assert.ok(name !== undefined); const backup = f.join(name);
  await fs.writeFile(backup, 'external change'); await assert.rejects(target.restorePreserved(operation, before), error('Conflict')); assert.equal(await exists(path), false); assert.deepEqual(await fs.readFile(backup), bytes('external change'));
});
