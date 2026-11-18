// Complete original workspace/lease/tests/change_bytes.rs, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Fixture, fs, path, manifest, input, error, LeaseError} from './lease-fixture.mts';
test('extracts_all_present_versions_including_binary_large_empty_and_deleted_files', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.unlink(path.join(work, 'sections/main.tex')); await fs.writeFile(path.join(work, 'empty'), Buffer.alloc(0)); const binary = Buffer.alloc(1024 * 1024 + 1, 255); await fs.writeFile(path.join(work, 'binary'), binary);
  const changes = await lease.changes(), captured: [string, string, Buffer][] = []; await lease.visitChangeBytes(changes, (change, side, bytes) => {captured.push([change.path, side, Buffer.from(bytes)]);});
  assert.deepEqual(captured, [['binary', 'After', binary], ['empty', 'After', Buffer.alloc(0)], ['sections/main.tex', 'Before', Buffer.from('user buffer')]]);
  let touched = false; await assert.rejects(lease.visitChangeBytes(changes.slice(0, 1), () => {touched = true;}), error('Conflict')); assert.equal(touched, false);
});
test('rejects_stale_source_metadata_and_changes_made_during_capture', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'sections/main.tex'), 'new');
  const changes = await lease.changes(), first = changes[0]; assert.ok(first?.source !== null && first?.source !== undefined); const forged = [{...first, source: {...first.source, revision: 'other'}}, ...changes.slice(1)];
  await assert.rejects(lease.visitChangeBytes(forged, () => {assert.fail('must reject before output');}), error('Conflict'));
  await assert.rejects(lease.visitChangeBytes(changes, async (_, side) => {if (side === 'After') await fs.writeFile(path.join(work, 'unexpected'), 'new path');}), error('Conflict'));
  await fs.unlink(path.join(work, 'unexpected')); await assert.rejects(lease.visitChangeBytes(changes, () => {throw new LeaseError('Unavailable');}), error('Unavailable'));
  await lease.visitChangeBytes(changes, () => undefined);
});
test('validates_links_modes_and_execution_quiescence_before_capture', async () => {
  await using temp = await Fixture.new(); const store = await temp.store(), lease = temp.own(await store.create(manifest(), input())), work = await lease.workingDirectory(); await fs.writeFile(path.join(work, 'new'), 'body'); const changes = await lease.changes();
  await fs.link(path.join(work, 'new'), temp.join('alias')); await assert.rejects(lease.visitChangeBytes(changes, () => {assert.fail('hardlink');})); await fs.unlink(temp.join('alias')); await fs.chmod(path.join(work, 'new'), 0o700);
  await assert.rejects(lease.visitChangeBytes(changes, () => {assert.fail('mode change');}), error('Conflict')); const execution = await lease.beginExecution();
  await assert.rejects(lease.visitChangeBytes(changes, () => {assert.fail('active writer');}), error('Busy')); await execution.close();
});
