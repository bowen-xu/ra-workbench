// All 17 original workspace/lease/tests.rs tests, preserving real locks, process and cleanup order.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MAX_FILE_BYTES} from '@research-assistant/agent-core/workspace';
import {journalName} from '../../../../src/agent/workspace/discard.mts';
import {Fixture, fs, path, randomUUID, WorkspaceStore, LeaseError, manifest, input, error, retryBusy, exists, duplicate, fifo} from './lease-fixture.mts';
test('delivery_handoff_preserves_the_reader_lock_and_disarms_the_old_writer', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), writer = temp.own(await store.create(structuredClone(m), input()));
  await assert.rejects(store.restore(m.identity), error('Busy')); await writer.releaseForDelivery(); await assert.rejects(writer.beginExecution(), error('Unauthorized'));
  await assert.rejects(writer.applyTextOperations([{path: 'x.tex', before: null, after: 'x'}]), error('Unauthorized'));
  const reader = temp.own(await store.restore(m.identity)); await writer.close(); await assert.rejects(store.restore(m.identity), error('Busy')); await reader.close(); temp.own(await store.restore(m.identity));
});
test('duplicated_descriptor_does_not_retain_released_application_ownership', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input()));
  const inherited = temp.own(duplicate(lease.lock.file)); await assert.rejects(store.restore(m.identity), error('Busy')); await lease.close(); const restored = temp.own(await store.restore(m.identity)); await restored.close(); await store.discard(m.identity); await inherited.close();
});
test('creates_independent_files_and_recovers_changes_under_exclusive_ownership', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input()));
  assert.deepEqual(await lease.changes(), []); await assert.rejects(store.restore(m.identity), error('Busy')); await assert.rejects(store.discard(m.identity), error('Busy'));
  const work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'sections/main.tex'), 'agent edit'); await fs.writeFile(path.join(work, 'new.bin'), Buffer.from([0, 255, 1]));
  assert.deepEqual(await fs.readFile(path.join(path.dirname(work), 'base/sections/main.tex')), Buffer.from('user buffer'));
  const changes = await lease.changes(); assert.equal(changes.length, 2); assert.equal(changes[1]?.kind, 'modified'); assert.equal(changes[1]?.source?.revision, 'disk:before-buffer'); await lease.close();
  const restored = temp.own(await retryBusy(() => store.restore(m.identity))); assert.deepEqual(restored.manifest(), m); assert.deepEqual(await restored.changes(), changes);
  await fs.unlink(path.join(work, 'sections/main.tex')); assert.equal((await restored.changes())[1]?.kind, 'deleted'); await restored.close(); await retryBusy(() => store.discard(m.identity)); assert.equal(await exists(path.dirname(work)), false);
});
test('native_text_patch_checks_before_bytes_and_reports_diff', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input()));
  const changes = await lease.applyTextOperations([{path: 'sections/main.tex', before: 'user buffer', after: 'agent edit'}]); assert.equal(changes.length, 1); assert.equal(changes[0]?.kind, 'modified');
  assert.deepEqual(await fs.readFile(path.join(await lease.workingDirectory(), 'sections/main.tex')), Buffer.from('agent edit'));
  await assert.rejects(lease.applyTextOperations([{path: 'sections/main.tex', before: 'stale', after: 'ignored'}]), error('ContentMismatch'));
});
test('native_text_patch_accepts_one_unique_context_hunk', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(); let lease = temp.own(await store.create(structuredClone(m), input()));
  const file = path.join(await lease.workingDirectory(), 'sections/main.tex'); await fs.writeFile(file, 'prefix\nuser buffer\nsuffix\n'); await lease.close(); lease = temp.own(await store.restore(m.identity));
  const changes = await lease.applyTextOperations([{path: 'sections/main.tex', before: 'user buffer', after: 'agent edit'}]); assert.equal(changes.length, 1); assert.equal(await fs.readFile(file, 'utf8'), 'prefix\nagent edit\nsuffix\n');
  await fs.writeFile(file, 'agent edit\nagent edit\n'); await assert.rejects(lease.applyTextOperations([{path: 'sections/main.tex', before: 'agent edit', after: 'replacement'}]), error('AmbiguousPatch'));
});
test('visits_current_work_bytes_and_rejects_late_changes', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'sections/main.tex'), 'compiled source');
  const seen: [string, Buffer][] = []; await lease.visitWorkBytes((file, bytes) => {seen.push([file.path, Buffer.from(bytes)]);}); assert.deepEqual(seen, [['sections/main.tex', Buffer.from('compiled source')]]);
  let mutated = false; await assert.rejects(lease.visitWorkBytes(async () => {if (!mutated) {await fs.writeFile(path.join(work, 'sections/main.tex'), 'changed during scan'); mutated = true;}}), error('Conflict'));
});
test('failed_preparation_rolls_back_only_its_new_directory', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), bad = input(); assert.ok(bad[0] !== undefined); bad[0].bytes = Buffer.from('different');
  await assert.rejects(store.create(structuredClone(m), bad), error('Conflict')); assert.equal(await exists(temp.join(m.identity.lease_id)), false); await assert.rejects(store.create(structuredClone(m), []), error('Incomplete'));
  const lease = temp.own(await store.create(structuredClone(m), input())); await assert.rejects(store.create(structuredClone(m), input()), error('Conflict')); assert.ok(await exists(await lease.workingDirectory()));
});
test('rejects_wrong_identity_tampered_baseline_and_incomplete_preparation', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), work = await lease.workingDirectory(); await lease.close();
  const other = {...m.identity, turn_id: randomUUID()}; await assert.rejects(retryBusy(() => store.restore(other)), error('Conflict')); await assert.rejects(retryBusy(() => store.discard(other)), error('Conflict'));
  await fs.writeFile(path.join(path.dirname(work), 'base/sections/main.tex'), 'changed'); await assert.rejects(retryBusy(() => store.restore(m.identity)), error('Conflict'));
  await fs.unlink(path.join(path.dirname(work), 'ready')); await assert.rejects(retryBusy(() => store.restore(m.identity)), error('Incomplete')); await retryBusy(() => store.discard(m.identity));
});
test('work_links_special_files_and_oversize_files_are_rejected_but_cleanup_never_follows_links', async () => {
  await using temp = await Fixture.new(); await using outside = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), work = await lease.workingDirectory();
  await fs.writeFile(outside.join('keep'), 'external'); await fs.symlink(outside.root, path.join(work, 'link')); await assert.rejects(lease.changes(), error('Invalid')); await fs.unlink(path.join(work, 'link'));
  fifo(path.join(work, 'fifo')); await assert.rejects(lease.changes(), error('Invalid')); await fs.unlink(path.join(work, 'fifo')); const huge = await fs.open(path.join(work, 'huge'), 'w'); try {await huge.truncate(Number(MAX_FILE_BYTES + 1n));} finally {await huge.close();}
  await assert.rejects(lease.changes(), error('Budget')); await fs.unlink(path.join(work, 'huge')); await fs.symlink(outside.root, path.join(work, 'link'));
  if (process.platform === 'linux') await fs.writeFile(Buffer.concat([Buffer.from(work + '/'), Buffer.from([255])]), 'invalid name');
  await lease.close(); await retryBusy(() => store.discard(m.identity)); assert.deepEqual(await fs.readFile(outside.join('keep')), Buffer.from('external'));
});
test('opened_storage_does_not_follow_a_replaced_root_path', async () => {
  await using temp = await Fixture.new(); const original = temp.join('storage'), moved = temp.join('pinned'); await fs.mkdir(original);
  const store = temp.own(await WorkspaceStore.open(await fs.realpath(original), async () => {await fs.rename(original, moved); await fs.mkdir(original); await fs.writeFile(path.join(original, 'keep'), 'replacement');}));
  const m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())); assert.deepEqual(await lease.changes(), []); await assert.rejects(lease.workingDirectory()); assert.ok(await exists(path.join(moved, m.identity.lease_id)));
  await lease.close(); await retryBusy(() => store.discard(m.identity)); assert.deepEqual(await fs.readFile(path.join(original, 'keep')), Buffer.from('replacement'));
});
test('parent_deletion_journal_recovers_after_child_metadata_is_removed', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), work = await lease.workingDirectory(); await lease.close();
  const parent = path.dirname(work), metadata = await fs.stat(parent, {bigint: true}), journal = temp.join(journalName(m.identity)); await fs.writeFile(journal, encodeJsonValue({identity: m.identity, device: metadata.dev, inode: metadata.ino})); await fs.unlink(path.join(parent, 'manifest.json'));
  await assert.rejects(retryBusy(() => store.restore(m.identity)), error('Incomplete')); const wrong = {...m.identity, turn_id: randomUUID()}; await assert.rejects(retryBusy(() => store.discard(wrong)), error('Conflict')); assert.ok(await exists(path.join(work, 'sections/main.tex')));
  await retryBusy(() => store.discard(m.identity)); assert.equal(await exists(parent), false); assert.equal(await exists(journal), false);
});
test('deletion_journal_cannot_delete_a_replacement_directory', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), work = await lease.workingDirectory(); await lease.close();
  const parent = path.dirname(work), metadata = await fs.stat(parent, {bigint: true}); await fs.writeFile(temp.join(journalName(m.identity)), encodeJsonValue({identity: m.identity, device: metadata.dev, inode: metadata.ino})); await fs.rename(parent, temp.join('moved-original')); await fs.mkdir(parent); await fs.writeFile(path.join(parent, 'keep'), 'replacement');
  await assert.rejects(retryBusy(() => store.discard(m.identity)), error('Conflict')); assert.deepEqual(await fs.readFile(path.join(parent, 'keep')), Buffer.from('replacement'));
});
test('hard_links_are_not_collected_and_filesystem_aliases_cannot_publish_a_wrong_baseline', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), original = manifest(), lease = temp.own(await store.create(structuredClone(original), input())), work = await lease.workingDirectory(); await fs.link(path.join(work, 'sections/main.tex'), path.join(work, 'hardlink')); await assert.rejects(lease.changes(), error('Invalid')); await lease.close(); await retryBusy(() => store.discard(original.identity));
  const aliased = manifest(), first = aliased.files[0]; assert.ok(first !== undefined); first.file.path = 'A.tex'; const second = structuredClone(first); second.file.path = 'a.tex'; aliased.files.push(second);
  try {const created = temp.own(await store.create(aliased, [{path: 'A.tex', bytes: Buffer.from('user buffer')}, {path: 'a.tex', bytes: Buffer.from('user buffer')}])); assert.deepEqual(await created.changes(), []);} catch (cause) {if (!error('Conflict')(cause)) throw cause; assert.equal(await exists(temp.join(aliased.identity.lease_id)), false);}
});
test('unauthorized_storage_and_replaced_live_worktree_are_rejected', async () => {
  await using temp = await Fixture.new(); await assert.rejects(WorkspaceStore.open(temp.root, () => {throw new LeaseError('Unauthorized');}), error('Unauthorized'));
  const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), work = await lease.workingDirectory(); await fs.rename(work, path.join(path.dirname(work), 'moved-work')); await fs.mkdir(work);
  await assert.rejects(lease.changes(), error('Conflict')); await assert.rejects(lease.workingDirectory(), error('Conflict')); await lease.close(); await retryBusy(() => store.discard(m.identity));
});
test('execution_guard_blocks_scan_and_cleanup_until_real_process_is_reaped', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), guard = await lease.beginExecution();
  await assert.rejects(lease.changes(), error('Busy')); await assert.rejects(lease.releaseForDelivery(), error('Busy')); await assert.rejects(lease.beginExecution(), error('Busy'));
  const session = await guard.spawn({program: '/bin/sh', arguments: ['-c', 'read line; printf edit > new.tex'], directory: guard.workingDirectory(), environment: new Map()}, {retainedBytes: 1024, executionTimeout: 5000, drainTimeout: 2000}, null); await lease.close(); await assert.rejects(store.discard(m.identity), error('Busy'));
  await session.write(Buffer.from('\n')); const result = await session.finish(); assert.equal(result.resourceError, null); const restored = temp.own(await retryBusy(() => store.restore(m.identity))); assert.equal((await restored.changes())[0]?.kind, 'added');
});
test('abandoned_execution_remains_unrestorable_and_undeletable_after_lock_release', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), guard = await lease.beginExecution(); await lease.close(); await assert.rejects(store.restore(m.identity), error('Busy')); await guard.close();
  await assert.rejects(retryBusy(() => store.restore(m.identity)), error('Incomplete')); await assert.rejects(retryBusy(() => store.discard(m.identity)), error('Incomplete')); assert.ok(await exists(temp.join(`${m.identity.lease_id}/execution.json`)));
});
test('incomplete_reaping_does_not_release_writer_intent', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), m = manifest(), lease = temp.own(await store.create(structuredClone(m), input())), guard = await lease.beginExecution();
  const session = await guard.spawn({program: '/bin/sleep', arguments: ['30'], directory: guard.workingDirectory(), environment: new Map()}, {retainedBytes: 1024, executionTimeout: 5000, drainTimeout: 0.000001}, null);
  const result = await session.shutdown(); assert.equal(result.drained, false); assert.ok(result.resourceError !== null); await assert.rejects(lease.changes(), error('Busy')); await lease.close(); await assert.rejects(retryBusy(() => store.discard(m.identity)), error('Incomplete'));
});
