import assert from 'node:assert/strict';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CodecCounters, Coordinator} from '@research-assistant/data-runtime';
import {openFixture, makeCommand as command} from '../compatibility/journal-fixture.mts';
import type {AdmissionGuard} from '@research-assistant/data-runtime';
import type {Command, Result} from '../compatibility/journal-fixture.mts';

const directory = fileURLToPath(new URL('../../.tmp/stages-3/data-runtime-lifecycle/', import.meta.url));
await rm(directory, {recursive: true, force: true}); await mkdir(directory, {recursive: true});
const passed: string[] = [];
async function check(name: string, test: () => Promise<void>): Promise<void> {await test(); passed.push(name);}
async function open(name: string) {
  const fixture = await openFixture(path.join(directory, name));
  const parts = await fixture.owner.shutdownIntoParts();
  const owner = await Coordinator.open(parts.log, parts.projector);
  return {...fixture, owner};
}

await check('original query error blocks subsequent admission and inspection stays nonmaterializing', async () => {
  const fixture = await open('query'); await fixture.owner.write(command(1));
  await assert.rejects(fixture.owner.query(async () => {throw new Error('SAFE_QUERY_FAILURE');}), /data_projection_failed/);
  assert.equal((await fixture.owner.inspect()).blocked, true);
  await assert.rejects(fixture.owner.write(command(2)), /data_recovery_required/);
  await fixture.owner.close(false); await fixture.projector.database.close();
});

await check('inspection keeps cached heads under admission before status SQL guard', async () => {
  const fixture = await open('inspection'); await fixture.owner.write(command(1));
  let release: (() => void) | undefined; let entered: (() => void) | undefined;
  const hold = new Promise<void>(resolve => {release = resolve;});
  const observed = new Promise<void>(resolve => {entered = resolve;});
  const inspecting = fixture.owner.inspectionGuard(async snapshot => {
    assert.equal(snapshot.materialized, 0n); assert.equal(snapshot.accepted.position, 1n); entered?.(); await hold;
    assert.equal((await fixture.projector.database.get('select position from pair where singleton=1'))?.position, 0);
  });
  await observed;
  let accepted = false; const queued = fixture.owner.write(command(2)).then(() => {accepted = true;});
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(accepted, false); release?.();
  await inspecting; await queued; await fixture.owner.close(); await fixture.projector.database.close();
});

await check('materialize guard captures W once, blocks explicitly and expires on release', async () => {
  const fixture = await open('guard'); await fixture.owner.write(command(1));
  let retained: AdmissionGuard<Command, Result> | undefined;
  await fixture.owner.materializeGuard(async guard => {
    retained = guard; assert.equal(guard.fence().position, 1n); assert.equal(guard.projector(), fixture.projector); guard.block();
  });
  assert.throws(() => retained?.fence(), /data_guard_released/);
  await assert.rejects(fixture.owner.acceptedFence(), /data_recovery_required/);
  await fixture.owner.close(false); await fixture.projector.database.close();
});

await check('shutdown closes admission before drain, syncs and remains inspectable/idempotent', async () => {
  const fixture = await open('shutdown'); await fixture.owner.write(command(1));
  assert.equal((await fixture.owner.shutdown()).position, 1n); assert.equal((await fixture.owner.shutdown()).position, 1n);
  assert.equal((await fixture.owner.inspect()).closed, true);
  await assert.rejects(fixture.owner.write(command(2)), /data_owner_closed/);
  await fixture.owner.close(); await fixture.projector.database.close();
});

await check('failed shutdown keeps closed/blocked metadata and accepted suffix', async () => {
  const fixture = await open('failed-shutdown'); await fixture.owner.write(command(1));
  fixture.projector.fault = () => {throw new Error('SAFE_SQL_FAILURE');};
  await assert.rejects(fixture.owner.shutdown(), /data_projection_failed/);
  const state = await fixture.owner.inspect(); assert.equal(state.closed, true); assert.equal(state.blocked, true); assert.ok(state.pendingBytes > 0);
  await assert.rejects(fixture.owner.shutdown(), /data_recovery_required/);
  fixture.projector.fault = undefined; await fixture.owner.close(false); await fixture.projector.database.close();
});

await check('shutdown into parts transfers the same still locked native log', async () => {
  const fixture = await open('handoff'); await fixture.owner.write(command(1));
  const parts = await fixture.owner.shutdownIntoParts(); assert.equal(parts.log, fixture.log); assert.equal(parts.projector, fixture.projector);
  await fixture.owner.close(); assert.equal((await parts.log.head()).position, 1n);
  await assert.rejects(fixture.owner.shutdownIntoParts(), /data_owner_closed/);
  const reopened = await Coordinator.open(parts.log, parts.projector); assert.equal((await reopened.acceptedFence()).position, 1n);
  await reopened.write(command(2)); await reopened.close(); await fixture.projector.database.close();
});

await check('explicit compaction requires durable and retention proof; sync returns epoch fence', async () => {
  const fixture = await open('compact'); const accepted = await fixture.owner.write(command(1));
  await assert.rejects(fixture.owner.compactPrefix({...accepted, sqlDurablePosition: 1n, retentionSafePosition: 1n}), /data_invalid_fence/);
  await fixture.owner.materialize(accepted);
  await assert.rejects(fixture.owner.compactPrefix({...accepted, sqlDurablePosition: 0n, retentionSafePosition: 1n}), /data_invalid_fence/);
  await fixture.owner.compactPrefix({...accepted, sqlDurablePosition: 1n, retentionSafePosition: 1n});
  const sync = await fixture.owner.sync(); assert.equal(sync.epoch, accepted.epoch); assert.equal(sync.position, 1n);
  assert.equal((await fixture.log.head()).compacted, 1n); const usage = await fixture.owner.purge(); assert.ok(usage.files >= 1);
  await fixture.owner.close(); await fixture.projector.database.close();
});

await check('original codec observer counts actual write, replay and cold decode', async () => {
  const fixture = await open('codec');
  const parts = await fixture.owner.shutdownIntoParts();
  const counters = new CodecCounters();
  const owner = await Coordinator.openObserved(parts.log, parts.projector, {}, counters);
  const input = command(1); await owner.write(input);
  const first = counters.snapshot();
  assert.equal(first.commandEncodes, 2n); assert.equal(first.commandRoundTrips, 1n);
  assert.equal(first.fingerprints, 2n); assert.equal(first.recordEncodes, 1n); assert.equal(first.recordDecodes, 1n);
  assert.equal(first.recordEncodedBytes, first.recordDecodedBytes);
  await owner.write(input); const replay = counters.snapshot();
  assert.equal(replay.commandEncodes, 3n); assert.equal(replay.commandRoundTrips, 2n); assert.equal(replay.fingerprints, 3n);
  assert.equal(replay.recordEncodes, 1n); await owner.close(false);
  const opened = await openFixture(path.join(directory, 'codec'));
  // The ordinary fixture already performed cold recovery; isolate the original retained suffix with a second accepted write.
  await opened.owner.write(command(2)); await opened.owner.close(false);
  const {SqliteLog} = await import('@research-assistant/data-runtime/sqlite');
  const cold = new CodecCounters();
  const log = await SqliteLog.open(path.join(directory, 'codec', 'journal.sqlite'), {epoch: (await opened.projector.state()).epoch});
  const recovered = await Coordinator.openObserved(log, opened.projector, {}, cold);
  assert.equal(cold.snapshot().recordDecodes, 1n); assert.equal(cold.snapshot().commandEncodes, 1n);
  assert.equal(cold.snapshot().commandRoundTrips, 0n); assert.equal(cold.snapshot().recordEncodes, 0n);
  assert.deepEqual(counters.snapshot(), replay); await recovered.close();
  await opened.projector.database.close(); await fixture.projector.database.close();
});

await writeFile(path.join(directory, 'result.json'), JSON.stringify({passed}, null, 2) + '\n');
console.log(JSON.stringify({passed: passed.length, cases: passed}));
