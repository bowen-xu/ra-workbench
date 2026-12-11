import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {DataRuntimeError} from '../../packages/data-runtime/src/contracts.mts';
import {canonicalJson} from '../../packages/data-runtime/src/codec.mts';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import {LogError} from '../../packages/data-runtime/src/error.mts';
import {makeCommand, openFixture} from './journal-fixture.mts';
import type {Command, ProjectionFault} from './journal-fixture.mts';
import type {LogFaultPhase} from '../../packages/data-runtime/src/raft-log.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-1-2/journal-contract/', import.meta.url));
await rm(directory, {recursive: true, force: true});
await mkdir(directory, {recursive: true});
const passed: string[] = [];

function code(expected: string): (error: unknown) => boolean {
  return error => error instanceof DataRuntimeError && error.code === expected;
}

async function scenario(name: string, test: (target: string) => Promise<void>): Promise<void> {
  await test(path.join(directory, name));
  passed.push(name);
}

await scenario('admission-receipts-immediate-read-fence', async target => {
  const {owner, projector, log} = await openFixture(target);
  const first = makeCommand(1);
  const automatic = await owner.write(first);
  assert.equal(automatic.materialized, false);
  assert.equal((await log.head()).position, 1n);
  assert.equal((await projector.state()).position, 0n);
  assert.equal((await projector.database.get('select count(*) as count from messages'))?.count, 0);
  assert.equal((await owner.write({...first})).replayed, true);
  await assert.rejects(owner.write({...first, text: 'conflicting'}), code('data_operation_conflict'));
  const second = makeCommand(2, '后续');
  const immediate = await owner.write(second, {mode: 'immediate', durability: 'device'});
  assert.equal(immediate.materialized, true);
  assert.equal((await log.head()).synced, 2n);
  assert.equal((await projector.state()).position, 2n);
  assert.equal((await projector.database.get('select body from messages'))?.body, first.text + second.text);
  assert.equal(projector.bodyUpdates, 1);
  assert.equal((await owner.write(first)).replayed, true);
  const read = await owner.read(async () => (await projector.database.get('select count(*) as count from receipts'))?.count);
  assert.equal(read.fence.position, 2n);
  assert.equal(read.value, 2);
  await assert.rejects(owner.barrier({epoch: randomUUID(), position: 1n}), code('data_epoch_mismatch'));
  await assert.rejects(owner.barrier({epoch: read.fence.epoch, position: 3n}), code('data_invalid_fence'));
  await owner.close();
  await projector.database.close();
  const reopenedLog = await RaftLog.open(path.join(target, 'journal-raft'), {epoch: read.fence.epoch});
  assert.equal((await reopenedLog.head()).position, 2n);
  assert.ok((await reopenedLog.extentUsage()).managedFiles >= 1);
  await reopenedLog.close();
});

await scenario('queued-command-and-result-ownership', async target => {
  const fixture = await openFixture(target);
  const command = {...makeCommand(1)};
  const originalText = command.text;
  const pending = fixture.owner.write(command);
  command.text = 'caller-mutated-after-enqueue';
  const receipt = await pending;
  const result = receipt.result as {ordinal: number; createdAt: string};
  result.ordinal = 999;
  const replay = await fixture.owner.write({...command, text: originalText}, {mode: 'immediate'});
  assert.equal(replay.result.ordinal, 1);
  assert.equal((await fixture.projector.database.get('select body from messages'))?.body, originalText);
  await fixture.owner.close();
  await fixture.projector.database.close();
});

await scenario('legacy-admission-retains-visibility-fence', async target => {
  const fixture = await openFixture(target);
  await fixture.owner.write(makeCommand(1));
  const receipt = await fixture.owner.write({...makeCommand(2), legacy: true}, {mode: 'immediate', durability: 'device'});
  assert.equal(receipt.legacy, true);
  assert.equal(receipt.replayed, true);
  assert.equal(receipt.position, 1n);
  assert.equal((await fixture.log.head()).position, 1n);
  assert.equal((await fixture.projector.database.get('select count(*) as count from receipts'))?.count, 1);
  await fixture.owner.close();
  await fixture.projector.database.close();
});

await scenario('concurrent-duplicates-and-held-query-guard', async target => {
  const {owner, projector} = await openFixture(target);
  const command = makeCommand(1);
  const duplicates = await Promise.all(Array.from({length: 24}, () => owner.write(command)));
  assert.equal(duplicates.filter(receipt => !receipt.replayed).length, 1);
  let release: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const hold = new Promise<void>(resolve => {release = resolve;});
  const entrance = new Promise<void>(resolve => {entered = resolve;});
  const query = owner.read(async () => {entered?.(); await hold; return 'guarded';});
  await entrance;
  let completed = false;
  const next = owner.write(makeCommand(2)).then(receipt => {completed = true; return receipt;});
  await new Promise<void>(resolve => setTimeout(resolve, 15));
  assert.equal(completed, false);
  release?.();
  assert.equal((await query).value, 'guarded');
  assert.equal((await next).position, 2n);
  await owner.close();
  await projector.database.close();
});

await scenario('threshold-bounds-and-bounded-replay', async target => {
  const fixture = await openFixture(target, {coordinator: {materializeRecords: 4, replayBatchRecords: 3}});
  const commands: Command[] = [];
  for (let index = 1; index <= 13; index++) {
    const command = makeCommand(index);
    commands.push(command);
    await fixture.owner.write(command);
  }
  assert.equal((await fixture.owner.inspect()).materialized, 12n);
  assert.equal(fixture.projector.bodyUpdates, 6);
  await fixture.owner.close(false);
  await fixture.projector.database.close();
  const reopened = await openFixture(target, {coordinator: {replayBatchRecords: 1}});
  assert.equal((await reopened.owner.inspect()).materialized, 13n);
  assert.equal((await reopened.projector.database.get('select body from messages'))?.body, commands.map(command => command.text).join(''));
  for (const command of commands) assert.equal((await reopened.owner.write(command)).replayed, true);
  assert.equal((await reopened.projector.database.get('select count(*) as count from logical_journal'))?.count, 13);
  await reopened.owner.close();
  await reopened.projector.database.close();
});

for (const phase of ['beforeAppend', 'afterAppendCommit', 'beforeSyncCommit', 'afterSyncCommit'] satisfies LogFaultPhase[]) {
  await scenario('unknown-' + phase, async target => {
    let active = false;
    const fixture = await openFixture(target, {log: {fault: current => {
      if (active && current === phase) throw Object.assign(new Error('synthetic native failure'), {code: 'SQLITE_IOERR'});
    }}});
    const command = makeCommand(1);
    if (phase.includes('Sync')) {
      await fixture.owner.write(command);
      active = true;
      await assert.rejects(fixture.owner.sync(), code('data_log_sync_unknown'));
    } else {
      active = true;
      await assert.rejects(fixture.owner.write(command), code('data_commit_unknown'));
    }
    await assert.rejects(fixture.owner.write(makeCommand(2)), code('data_recovery_required'));
    await fixture.owner.close(false);
    await fixture.projector.database.close();
    const reopened = await openFixture(target);
    const retry = await reopened.owner.write(command);
    assert.equal(retry.position, 1n);
    assert.equal(retry.replayed, phase !== 'beforeAppend');
    await reopened.owner.barrier();
    assert.equal((await reopened.projector.database.get('select count(*) as count from receipts'))?.count, 1);
    await reopened.owner.close();
    await reopened.projector.database.close();
  });
}

for (const phase of ['afterProjectionData', 'beforeProjectionCommit', 'afterProjectionCommit'] satisfies ProjectionFault[]) {
  await scenario('atomic-projection-' + phase, async target => {
    const fixture = await openFixture(target);
    fixture.projector.fault = current => {if (current === phase) throw new Error('synthetic projection failure');};
    const command = makeCommand(1);
    await assert.rejects(fixture.owner.write(command, {mode: 'immediate'}), code('data_accepted_incomplete'));
    const committed = phase === 'afterProjectionCommit' ? 1 : 0;
    assert.equal((await fixture.projector.state()).position, BigInt(committed));
    assert.equal((await fixture.projector.database.get('select count(*) as count from receipts'))?.count, committed);
    assert.equal((await fixture.projector.database.get('select count(*) as count from messages'))?.count, committed);
    await assert.rejects(fixture.owner.read(async () => null), code('data_recovery_required'));
    await fixture.owner.close(false);
    await fixture.projector.database.close();
    const reopened = await openFixture(target);
    assert.equal((await reopened.owner.write(command)).replayed, true);
    assert.equal((await reopened.projector.state()).position, 1n);
    assert.equal((await reopened.projector.database.get('select body from messages'))?.body, command.text);
    await reopened.owner.close();
    await reopened.projector.database.close();
  });
}

await scenario('proof-gated-reclaim-and-receipts-survive', async target => {
  const fixture = await openFixture(target);
  const command = makeCommand(1);
  await fixture.owner.write(command);
  fixture.projector.retentionSafe = false;
  assert.equal(await fixture.owner.maintain(), false);
  assert.equal((await fixture.log.head()).compacted, 0n);
  fixture.projector.retentionSafe = true;
  assert.equal(await fixture.owner.maintain(), true);
  assert.equal((await fixture.log.head()).compacted, 1n);
  // Original log.rs::read_range and compact_only_deletes_the_attested_prefix.
  await assert.rejects(fixture.log.readRange(1n, 10, 100000), error => error instanceof LogError && error.kind === 'Compacted');
  assert.deepEqual(await fixture.log.readRange(2n, 10, 100000), []);
  assert.equal((await fixture.owner.write(command)).replayed, true);
  await fixture.owner.close(false);
  await fixture.projector.database.close();
  const reopened = await openFixture(target);
  assert.equal((await reopened.owner.write(command)).replayed, true);
  await reopened.owner.close();
  await reopened.projector.database.close();
});

await scenario('invalid-reclaim-proof-blocks-owner', async target => {
  const fixture = await openFixture(target);
  await fixture.owner.write(makeCommand(1));
  const state = await fixture.owner.barrier();
  fixture.projector.proofOverride = {...state, sqlDurablePosition: 0n, retentionSafePosition: 1n};
  await assert.rejects(fixture.owner.maintain(), code('data_recovery_required'));
  assert.equal((await fixture.log.head()).compacted, 0n);
  await fixture.owner.close(false);
  await fixture.projector.database.close();
});

for (const phase of ['beforeCompactCommit', 'afterCompactCommit'] satisfies LogFaultPhase[]) {
  await scenario('unknown-reclaim-' + phase, async target => {
    const fixture = await openFixture(target, {log: {fault: current => {
      if (current === phase) throw new Error('synthetic reclaim failure');
    }}});
    const command = makeCommand(1);
    await fixture.owner.write(command);
    await assert.rejects(fixture.owner.maintain(), code('data_recovery_required'));
    await assert.rejects(fixture.owner.write(makeCommand(2)), code('data_recovery_required'));
    await fixture.owner.close(false);
    await fixture.projector.database.close();
    const reopened = await openFixture(target);
    assert.equal((await reopened.log.head()).compacted, phase === 'afterCompactCommit' ? 1n : 0n);
    assert.equal((await reopened.owner.write(command)).replayed, true);
    await reopened.owner.close();
    await reopened.projector.database.close();
  });
}

await scenario('capacity-rejects-before-admission-then-safe-retries', async target => {
  const fixture = await openFixture(target, {log: {targetFileBytes: 64 * 1024, purgeThresholdBytes: 64 * 1024,
    rewriteThresholdBytes: 64 * 1024, maxManagedBytes: 512 * 1024, maintenanceReserveBytes: 128 * 1024}});
  fixture.projector.retentionSafe = false;
  let ordinal = 1;
  let rejected: Command | undefined;
  for (; ordinal < 1000; ordinal++) {
    const command = makeCommand(ordinal, 'x'.repeat(2048));
    const head = (await fixture.log.head()).position;
    try {await fixture.owner.write(command);} catch (cause) {
      assert.ok(code('data_write_not_accepted')(cause));
      assert.equal((await fixture.log.head()).position, head);
      assert.equal((await fixture.owner.inspect()).blocked, false);
      rejected = command;
      break;
    }
  }
  assert.ok(rejected);
  assert.ok(await fixture.log.managedBytes() <= 512 * 1024);
  fixture.projector.retentionSafe = true;
  const receipt = await fixture.owner.write(rejected);
  assert.equal(receipt.position, BigInt(ordinal));
  await fixture.owner.close();
  await fixture.projector.database.close();
});

await scenario('capacity-drain-error-keeps-new-command-not-accepted', async target => {
  const fixture = await openFixture(target, {log: {targetFileBytes: 64 * 1024, purgeThresholdBytes: 64 * 1024,
    rewriteThresholdBytes: 64 * 1024, maxManagedBytes: 512 * 1024, maintenanceReserveBytes: 128 * 1024}});
  fixture.projector.retentionSafe = false;
  let rejected: Command | undefined;
  for (let ordinal = 1; ordinal < 1000; ordinal++) {
    const command = makeCommand(ordinal, 'x'.repeat(2048));
    try {await fixture.owner.write(command);} catch (cause) {
      assert.ok(code('data_write_not_accepted')(cause));
      rejected = command;
      break;
    }
  }
  assert.ok(rejected);
  const head = await fixture.log.head();
  fixture.projector.reclaimFence = async () => {throw new Error('synthetic durable-prefix failure');};
  await assert.rejects(fixture.owner.write(rejected), code('data_write_not_accepted'));
  assert.equal((await fixture.log.head()).position, head.position);
  assert.equal((await fixture.owner.inspect()).blocked, true);
  await fixture.owner.close(false);
  await fixture.projector.database.close();
});

for (const point of ['afterPreparing', 'afterLog'] as const) {
  await scenario('recoverable-bootstrap-' + point, async target => {
    await assert.rejects(openFixture(target, {bootstrapFault: point}), /synthetic bootstrap stop/);
    const fixture = await openFixture(target);
    await fixture.owner.write(makeCommand(1));
    await fixture.owner.close();
    await fixture.projector.database.close();
  });
}

await scenario('pairing-refuses-orphan-replacement-and-missing-log', async target => {
  const fixture = await openFixture(target);
  const epoch = (await fixture.log.head()).epoch;
  await fixture.owner.close();
  await fixture.projector.database.close();
  await assert.rejects(RaftLog.open(path.join(target, 'journal-raft'), {epoch: randomUUID()}), code('data_epoch_mismatch'));
  await rm(path.join(target, 'journal-raft'), {recursive: true, force: true});
  await assert.rejects(openFixture(target), code('data_missing_log'));
  const orphan = path.join(target, 'orphan');
  await mkdir(orphan);
  const log = await RaftLog.open(path.join(orphan, 'journal-raft'), {epoch, initialize: 'fresh'});
  await log.close();
  await assert.rejects(openFixture(orphan), code('data_orphan_log'));
});

await scenario('exclusive-log-lock-and-external-watermark-change', async target => {
  const fixture = await openFixture(target);
  const head = await fixture.log.head();
  await assert.rejects(RaftLog.open(path.join(target, 'journal-raft'), {epoch: head.epoch}), code('data_log_open_failed'));
  await fixture.projector.database.run('update pair set position=1');
  await assert.rejects(fixture.owner.write(makeCommand(1)), code('data_projection_failed'));
  await assert.rejects(fixture.owner.write(makeCommand(1)), code('data_recovery_required'));
  await fixture.owner.close(false);
  await fixture.projector.database.close();
});

await scenario('corrupt-payload-fails-recovery', async target => {
  const fixture = await openFixture(target);
  const epoch = (await fixture.log.head()).epoch;
  await fixture.owner.close(false);
  await fixture.projector.database.close();
  const rawLog = await RaftLog.open(path.join(target, 'journal-raft'), {epoch});
  await rawLog.append(1n, Buffer.from('{"schemaVersion":999}'), true);
  await rawLog.close();
  await assert.rejects(openFixture(target), code('data_corrupt_record'));
});

await scenario('physical-checksum-corruption-fails-before-record-decoding', async target => {
  const fixture = await openFixture(target);
  await fixture.owner.write(makeCommand(1), {mode: 'immediate', durability: 'device'});
  await fixture.owner.close(false);
  await fixture.projector.database.close();
  const logDir = path.join(target, 'journal-raft');
  const raftFile = (await readdir(logDir)).find(name => name.endsWith('.raftlog'));
  assert.ok(raftFile);
  const full = path.join(logDir, raftFile);
  const bytes = Buffer.from(await readFile(full));
  assert.ok(bytes.length > 32);
  bytes[4] = (bytes[4] ?? 0) ^ 0xff;
  await writeFile(full, bytes);
  await assert.rejects(openFixture(target), error => error instanceof DataRuntimeError && ['data_log_open_failed', 'data_corrupt_log', 'data_invalid_pairing'].includes(error.code));
});

await scenario('positions-beyond-javascript-safe-integer', async target => {
  const fixture = await openFixture(target);
  const epoch = (await fixture.log.head()).epoch;
  await fixture.owner.close();
  await fixture.projector.database.close();
  const position = 9007199254740993n;
  const sql = await sqlite3.open(path.join(target, 'projection.sqlite'));
  await sql.run('update pair set position=?,durable_position=?', position, position);
  await sql.close();
  await rm(path.join(target, 'journal-raft'), {recursive: true, force: true});
  const log = await RaftLog.restoreMaterializedPrefix(path.join(target, 'journal-raft'), {
    epoch, position, sqlDurablePosition: position, retentionSafePosition: position,
    migrationId: randomUUID(), snapshotSha256: createHash('sha256').update('synthetic-high-pos').digest('hex'),
  });
  await log.close();
  const reopened = await openFixture(target);
  const command = makeCommand(1);
  assert.equal((await reopened.owner.write(command, {mode: 'immediate'})).position, position + 1n);
  assert.equal((await reopened.projector.lookup(command.operationId))?.position, position + 1n);
  await reopened.owner.close();
  await reopened.projector.database.close();
});

await scenario('strict-codec-and-invalid-configuration', async target => {
  assert.equal(canonicalJson({'10': 'a', '2': 'b', '🙂': 'c', '\uffff': 'd'}), '{"10":"a","2":"b","￿":"d","🙂":"c"}');
  assert.equal(canonicalJson([1n, 9007199254740993n, 18446744073709551615n, -9223372036854775808n]), '[1,9007199254740993,18446744073709551615,-9223372036854775808]');
  assert.equal(canonicalJson(9007199254740992), '9007199254740992.0');
  for (const invalid of [NaN, Infinity, undefined, '\ud800', new Date(), Array(1)]) assert.throws(() => canonicalJson(invalid));
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic));
  const fixture = await openFixture(target);
  const state = await fixture.projector.state();
  await fixture.owner.close();
  const log = await RaftLog.open(path.join(target, 'journal-raft'), {epoch: state.epoch});
  await assert.rejects(Coordinator.open(log, fixture.projector, {materializeRecords: 0}), code('data_invalid_configuration'));
  await fixture.projector.database.close();
});

await writeFile(path.join(directory, 'result.json'), JSON.stringify({node: process.version, passed,
  count: passed.length, scope: 'Synthetic paired databases; native WAL transactions; no power-loss guarantee'}, null, 2) + '\n');
console.log(JSON.stringify({count: passed.length, passed}));
