// Original refs: src/log/tests.rs; exercises the real Rust raft-engine adapter through RaftLog.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import type {RaftLogOptions} from '../../packages/data-runtime/src/raft-log.mts';
import {MAX_POSITION} from '../../packages/data-runtime/src/envelope.mts';

const root = fileURLToPath(new URL('../../.tmp/stages-3/original-log/', import.meta.url));
await mkdir(root, {recursive: true});
async function logDirectory() {return path.join(await mkdtemp(path.join(root, 'case-')), 'data-log');}
async function fresh(dir: string, options: Partial<RaftLogOptions> = {}) {
  return RaftLog.open(dir, {epoch: randomUUID(), initialize: 'fresh', ...options});
}
async function append(log: RaftLog, count: number) {
  for (let p = 1; p <= count; p++) await log.append(BigInt(p), Buffer.from(`mutation-${p}`), false);
}
function randomPayload(position: number, store = 0): Buffer {
  let state = BigInt(position + store * 1024) * 0x12345678n + 1n;
  const output = Buffer.alloc(48 * 1024);
  for (let i = 0; i < output.length; i++) {
    state = BigInt.asUintN(64, state ^ (state << 13n));
    state ^= state >> 7n;
    state = BigInt.asUintN(64, state ^ (state << 17n));
    output[i] = Number(state & 255n);
  }
  return output;
}

test('serial_unsynced_writes_reopen_before_a_desktop_file_fills', async () => {
  const dir = await logDirectory(); const epoch = randomUUID();
  let log = await fresh(dir, {epoch}); await append(log, 41);
  assert.equal((await log.head()).synced, 0n); assert.ok((await log.purge()).bytesOnDisk < 4194304); await log.close();
  log = await RaftLog.open(dir, {epoch}); assert.equal((await log.head()).position, 41n);
  const records = await log.readRange(1n, 100, 4096);
  assert.equal(records.length, 41); assert.deepEqual(records[40]?.payload, Buffer.from('mutation-41'));
  await log.append(42n, Buffer.from('after reopen'), false); assert.equal((await log.head()).position, 42n); await log.close();
});

test('native_extent_account_tracks_raft_growth_and_purge', async () => {
  const dir = await logDirectory(); const epoch = randomUUID();
  const log = await fresh(dir, {epoch, targetFileBytes: 64 * 1024, purgeThresholdBytes: 64 * 1024, rewriteThresholdBytes: 64 * 1024, maxManagedBytes: 1024 * 1024, maintenanceReserveBytes: 128 * 1024});
  const opened = (await log.extentUsage()).managedFileExtentBytes;
  await log.append(1n, randomPayload(1), false);
  await log.append(2n, randomPayload(2), false);
  const appended = (await log.extentUsage()).managedFileExtentBytes;
  assert.ok(appended > opened);
  await log.sync(); await log.purge();
  assert.ok((await log.extentUsage()).managedFiles >= 1);
  await log.close();
});

test('bounded_reads_report_an_oversized_first_record_and_never_skip_it', async () => {
  const log = await fresh(await logDirectory());
  await log.append(1n, Buffer.from('large-record'), false); await log.append(2n, Buffer.from('x'), false);
  await assert.rejects(log.readRange(1n, 2, 2), /log_record_too_large/);
  assert.equal((await log.readRange(1n, 1, 100)).length, 1);
  assert.deepEqual((await log.readRange(2n, 2, 1))[0]?.payload, Buffer.from('x'));
  assert.equal((await log.readRange(3n, 2, 1)).length, 0);
  await log.close();
});

test('compact_only_deletes_the_attested_prefix_and_never_resets_global_positions', async () => {
  const dir = await logDirectory(); const epoch = randomUUID();
  let log = await fresh(dir, {epoch}); await append(log, 6); await log.compact(2n);
  await assert.rejects(log.readRange(1n, 1, 100), /log_compacted/);
  assert.deepEqual((await log.readRange(3n, 10, 100)).map(r => r.position), [3n, 4n, 5n, 6n]);
  await assert.rejects(log.compact(7n)); await log.sync(); await log.close();
  log = await RaftLog.open(dir, {epoch}); assert.equal((await log.head()).compacted, 2n);
  await log.compact(6n); await log.close();
  log = await RaftLog.open(dir, {epoch}); assert.equal((await log.head()).position, 6n); assert.equal((await log.head()).compacted, 6n);
  await log.append(7n, Buffer.from('still monotonic'), false);
  assert.equal((await log.readRange(7n, 1, 100))[0]?.position, 7n); await log.close();
});

test('epoch_mismatch_or_nonempty_log_without_metadata_cannot_initialize_a_fresh_store', async () => {
  const dir = await logDirectory(); const log = await fresh(dir); await log.close();
  await assert.rejects(RaftLog.open(dir, {epoch: randomUUID()}), /data_epoch_mismatch/);
  const foreign = await logDirectory(); await mkdir(foreign, {recursive: true});
  await writeFile(path.join(foreign, 'foreign.txt'), 'existing content');
  await assert.rejects(RaftLog.open(foreign, {epoch: randomUUID(), initialize: 'fresh'}), /data_invalid_pairing/);
});

test('invalid_position_is_rejected_before_any_engine_write', async () => {
  const log = await fresh(await logDirectory());
  await assert.rejects(log.append(2n, Buffer.from('gap'), false));
  await log.append(1n, Buffer.from('first'), false);
  await assert.rejects(log.append(1n, Buffer.from('overwrite'), false));
  assert.deepEqual((await log.readRange(1n, 1, 100))[0]?.payload, Buffer.from('first'));
  await log.close();
});

test('identical_file_layouts_in_different_stores_never_share_a_cached_entry', async () => {
  const dirs = [await logDirectory(), await logDirectory()] as const;
  const epochs = [randomUUID(), randomUUID()] as const;
  const data = ['first-data', 'other-data'] as const;
  for (const i of [0, 1] as const) {
    const log = await fresh(dirs[i], {epoch: epochs[i]});
    await log.append(1n, Buffer.from(data[i]), false);
    assert.deepEqual((await log.readRange(1n, 1, 100))[0]?.payload, Buffer.from(data[i]));
    await log.close();
  }
  const log = await RaftLog.open(dirs[0], {epoch: epochs[0]});
  assert.deepEqual((await log.readRange(1n, 1, 100))[0]?.payload, Buffer.from('first-data'));
  await log.close();
});

test('purge_preserves_live_entries_until_compaction_and_retains_the_accepted_suffix', async () => {
  const dir = await logDirectory(); const epoch = randomUUID();
  const cfg = {epoch, targetFileBytes: 131072, purgeThresholdBytes: 131072, rewriteThresholdBytes: 131072};
  let log = await fresh(dir, cfg);
  for (let p = 1; p <= 20; p++) await log.append(BigInt(p), randomPayload(p), false);
  await log.purge(); assert.equal((await log.readRange(1n, 20, 2097152)).length, 20);
  const suffix = await log.readRange(17n, 4, 1048576);
  await log.compact(16n); await log.purge(); assert.deepEqual(await log.readRange(17n, 4, 1048576), suffix); await log.close();
  log = await RaftLog.open(dir, cfg); assert.equal((await log.head()).position, 20n);
  assert.equal((await log.head()).compacted, 16n); assert.deepEqual(await log.readRange(17n, 4, 1048576), suffix); await log.close();
});

test('purge_rewrite_never_reuses_another_stores_identically_positioned_block', async () => {
  for (let store = 1; store <= 2; store++) {
    const dir = await logDirectory(); const epoch = randomUUID();
    const cfg = {epoch, targetFileBytes: 131072, purgeThresholdBytes: 131072, rewriteThresholdBytes: 131072};
    let log = await fresh(dir, cfg);
    for (let p = 1; p <= 21; p++) await log.append(BigInt(p), randomPayload(p, store), false);
    const tail = await log.readRange(20n, 2, 1048576);
    await log.compact(19n); await log.purge(); await log.close();
    log = await RaftLog.open(dir, cfg); assert.deepEqual(await log.readRange(20n, 2, 1048576), tail); await log.close();
  }
});

test('adapter_retains_original_full_u64_position_ceiling', async () => {
  const dir = await logDirectory(); const epoch = randomUUID(); const migrationId = randomUUID();
  const position = MAX_POSITION - 1n;
  const log = await RaftLog.restoreMaterializedPrefix(dir, {epoch, position, sqlDurablePosition: position, retentionSafePosition: position, migrationId, snapshotSha256: '1'.repeat(64)});
  await log.append(MAX_POSITION, Buffer.from('last original position'), true);
  assert.equal((await log.head()).position, MAX_POSITION);
  await assert.rejects(log.append(MAX_POSITION + 1n, Buffer.from('overflow'), true)); await log.close();
  const reopened = await RaftLog.open(dir, {epoch});
  assert.equal((await reopened.head()).position, MAX_POSITION);
  assert.deepEqual((await reopened.readRange(MAX_POSITION, 1, 100))[0]?.payload, Buffer.from('last original position'));
  await reopened.close();
});
