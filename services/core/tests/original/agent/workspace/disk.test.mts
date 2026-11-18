// All six original core/agent/workspace/disk/tests.rs tests at c54f796. Not executed.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Fixture, DiskTarget, fs, bytes, version, randomUUID, error, digest, exists} from './disk-fixture.mts';
test('publishes_complete_binary_and_mode_without_overwriting_existing_files', async () => {
  await using f = await Fixture.new(); await fs.mkdir(f.join('assets')); const target = await f.target('assets/data.bin');
  const data = Buffer.from([0, 255, 13, 10, ...Buffer.from('body')]), expected = version(data, true);
  assert.equal(await target.observe(), null); assert.deepEqual(await target.create(randomUUID(), data, expected), expected);
  assert.deepEqual(await target.observe(), expected); assert.deepEqual(await fs.readFile(f.join('assets/data.bin')), data);
  assert.equal((await fs.stat(f.join('assets/data.bin'))).mode & 0o777, 0o700);
  await assert.rejects(target.create(randomUUID(), bytes('replacement'), version('replacement', false)), error('Conflict'));
  assert.deepEqual(await target.observe(), expected); assert.equal((await fs.readdir(f.join('assets'))).length, 1);
});
test('refuses_unsafe_paths_occupied_names_and_replaced_parents', async () => {
  await using f = await Fixture.new(); await assert.rejects(DiskTarget.open(f.root, '../escape'));
  await fs.mkdir(f.join('parent')); const target = await f.target('parent/new.tex'); await fs.rename(f.join('parent'), f.join('moved')); await fs.mkdir(f.join('parent'));
  await assert.rejects(target.create(randomUUID(), bytes('x'), version('x', false)), error('Conflict'));
  assert.equal(await exists(f.join('moved/new.tex')), false); assert.equal(await exists(f.join('parent/new.tex')), false);
  await fs.symlink(f.join('parent'), f.join('alias')); await assert.rejects(DiskTarget.open(f.root, 'alias/new.tex'));
  await fs.symlink(f.join('missing'), f.join('link.tex')); const linked = await f.target('link.tex'); await assert.rejects(linked.observe());
  await assert.rejects(linked.create(randomUUID(), bytes('x'), version('x', false)), error('Conflict')); assert.ok((await fs.lstat(f.join('link.tex'))).isSymbolicLink());
  const directory = await f.target('parent'); await assert.rejects(directory.observe()); await assert.rejects(directory.create(randomUUID(), bytes('x'), version('x', false)), error('Conflict'));
});
test('validates_frozen_bytes_before_any_mutation_and_preserves_existing_stage', async () => {
  await using f = await Fixture.new(); const target = await f.target('new.tex');
  await assert.rejects(target.create(randomUUID(), bytes('x'), version('wrong', false)), error('Invalid')); assert.equal((await fs.readdir(f.root)).length, 0);
  const operation = randomUUID(), stage = f.join(`.agent-create-${operation}-${digest('new.tex')}.tmp`); await fs.writeFile(stage, 'old attempt');
  await assert.rejects(target.create(operation, bytes('x'), version('x', false)), error('RecoveryRequired'));
  assert.deepEqual(await fs.readFile(stage), bytes('old attempt')); assert.equal(await exists(f.join('new.tex')), false);
});
test('observes_empty_files_but_rejects_hard_links', async () => {
  await using f = await Fixture.new(); const target = await f.target('empty.tex'); await target.create(randomUUID(), bytes(''), version('', false));
  assert.deepEqual(await target.observe(), version('', false)); await fs.link(f.join('empty.tex'), f.join('alias.tex')); await assert.rejects(target.observe(), error('Conflict'));
});
test('reconciles_only_the_verified_redundant_publication_link', async () => {
  await using f = await Fixture.new(); const target = await f.target('new.tex'), operation = randomUUID(), stage = f.join(target.temporaryName(operation)); await fs.writeFile(stage, 'complete');
  await assert.rejects(target.reconcileCreate(operation, version('complete', false))); assert.ok(await exists(stage)); assert.equal(await exists(f.join('new.tex')), false);
  await fs.link(stage, f.join('new.tex')); await assert.rejects(target.observe());
  assert.deepEqual(await target.reconcileCreate(operation, version('complete', false)), version('complete', false));
  assert.equal(await exists(stage), false); assert.deepEqual(await fs.readFile(f.join('new.tex')), bytes('complete'));
  assert.deepEqual(await target.reconcileCreate(operation, version('complete', false)), version('complete', false));
});
test('preserves_unrelated_or_modified_staging_artifacts', async () => {
  await using f = await Fixture.new(); const target = await f.target('new.tex'), operation = randomUUID(), stage = f.join(target.temporaryName(operation)), destination = f.join('new.tex');
  await fs.writeFile(stage, 'complete'); await fs.writeFile(destination, 'complete'); await assert.rejects(target.reconcileCreate(operation, version('complete', false))); assert.ok(await exists(stage));
  await fs.unlink(destination); await fs.link(stage, destination); await fs.writeFile(destination, 'user change'); await assert.rejects(target.reconcileCreate(operation, version('complete', false)));
  assert.deepEqual(await fs.readFile(stage), bytes('user change')); assert.deepEqual(await fs.readFile(destination), bytes('user change'));
});
