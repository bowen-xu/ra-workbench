// Original storage_startup_terminal_queue_tests.rs: ten real pending-suffix tests.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {readdir} from 'node:fs/promises';
import {HistoryQuery} from '@research-assistant/agent-core/conversation';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {appliedVersions, validateKnownVersionsAgainst} from '../../services/core/src/storage/startup.mts';
import {deployedTrigger} from '../../services/core/src/storage/startup-terminal-queue.mts';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {readHistory} from '../../services/core/src/agent/repository/journal.mts';
import {registerFunctions} from '../../services/core/src/storage/schema-compat.mts';
import {TerminalStartupFixture, closeStore, queue, preserved} from './data-migration-original-terminal-upgrades-startup-fixture.mts';
import {latest, checksums, scalar, integer, sql, open} from './data-migration-original-terminal-upgrades-fixture.mts';
test('deployed_219_paired_log_upgrades_and_reopens_with_pending_history', async () => {
  const f = await TerminalStartupFixture.create(219, 4, 'interrupted'), store = await f.factory(), db = store.sharedAgentConnection(); await db.withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(store);
  const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(reopened);
});
test('deployed_217_pending_log_replays_before_interleaving_version_fence', async () => {
  const f = await TerminalStartupFixture.create(217, 4, 'interrupted'), store = await f.factory(), db = store.sharedAgentConnection();
  await db.withGuard(async guard => {await f.assertRecovered(guard.raw); const versions = await appliedVersions(guard.raw); assert.equal(versions.at(-1), MIGRATIONS.at(-1)?.version); assert.throws(() => validateKnownVersionsAgainst(versions, MIGRATIONS.filter(migration => migration.version <= 217)), /DATA_RUNTIME_MIGRATION_UNKNOWN_VERSION: version=218/u);}); await closeStore(store);
  const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(reopened);
});
test('failed_interleaving_version_fence_keeps_replayed_suffix_for_retry', async () => {
  const owner = 'startup:failed_interleaving_version_fence_keeps_replayed_suffix_for_retry', f = await TerminalStartupFixture.create(217, 4, 'interrupted'); await f.withSql(db => db.exec(sql(owner, 0))); await assert.rejects(f.factory());
  await f.withSql(async db => {assert.equal(await latest(db), 217n); assert.deepEqual(await checksums(db, 217), f.checksums); assert.equal(await integer(db, sql(owner, 1)), 2n); const history = await readHistory(db, HistoryQuery.new(f.record.conversation_id, 0n, 100)); assert.deepEqual(history.items.map(item => item.toWire()), f.events.map(item => item.toWire())); await db.exec(sql(owner, 2));});
  const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(reopened);
});
test('deployed_216_pending_log_replays_through_217_without_fabricated_intent', async () => {
  const owner = 'startup:deployed_216_pending_log_replays_through_217_without_fabricated_intent', f = await TerminalStartupFixture.create(216, 4, 'interrupted');
  await f.withSql(async db => {registerFunctions(db); await db.run(sql(owner, 0), []); await db.run(sql(owner, 1), [f.record.conversation_id]);});
  const store = await f.factory(); await store.sharedAgentConnection().withGuard(async guard => {await f.assertRecovered(guard.raw); const row = await guard.raw.get(sql(owner, 2), [f.record.conversation_id]); assert.ok(row); assert.deepEqual(Object.values(row).map(value => BigInt(value as number | bigint)), [0n, 0n, 1n]);}); await closeStore(store);
  const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(reopened);
});
test('deployed_215_pending_log_replays_before_216_backfill_and_survives_reopen', async () => {
  const owner = 'startup:deployed_215_pending_log_replays_before_216_backfill_and_survives_reopen', f = await TerminalStartupFixture.create(215, 4, 'interrupted');
  await f.withSql(async db => {registerFunctions(db); await db.run(sql(owner, 0), []); await db.run(sql(owner, 1), [f.record.conversation_id]);});
  const store = await f.factory(); await store.sharedAgentConnection().withGuard(async guard => {await f.assertRecovered(guard.raw); await guard.raw.run(sql(owner, 2), []); assert.equal(await integer(guard.raw, sql(owner, 3), [f.record.conversation_id]), 1n);}); await closeStore(store);
  const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(async guard => {assert.equal(await integer(guard.raw, sql(owner, 4), [f.record.conversation_id]), 1n);}); await closeStore(reopened);
});
test('actual_213_pending_terminal_v3_v4_replays_through_registered_215_and_reopens', async () => {
  for (const snapshot of [3, 4]) for (const outcome of ['failed', 'canceled', 'interrupted'] as const) {
    const owner = 'startup:actual_213_pending_terminal_v3_v4_replays_through_registered_215_and_reopens', f = await TerminalStartupFixture.create(213, snapshot, outcome), store = await f.factory(); await store.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await assert.rejects(SqliteLog.open(f.logPath, {epoch: f.epoch}));
    const backup = (await readdir(path.join(f.root, 'backups'))).map(file => path.join(f.root, 'backups', file)).find(file => path.extname(file) === '.sqlite3'); assert.ok(backup); const old = await open(backup);
    try {assert.equal(await latest(old), 213n); assert.deepEqual(await queue(old, f.record.conversation_id), f.queue); assert.deepEqual(await preserved(old), f.preserved); assert.equal(await integer(old, sql(owner, 0)), 1n);} finally {await old.close();}
    const backupLog = await SqliteLog.open(backup.slice(0, -path.extname(backup).length) + '.journal.sqlite', {epoch: f.epoch}); try {assert.equal((await backupLog.head()).position, 2n);} finally {await backupLog.close();}
    await closeStore(store); const reopened = await f.factory(); await reopened.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(reopened);
  }
});
test('failed_215_registration_leaves_old_trigger_and_the_exact_pending_suffix', async () => {
  const owner = 'startup:failed_215_registration_leaves_old_trigger_and_the_exact_pending_suffix', f = await TerminalStartupFixture.create(213, 4, 'failed'); await f.withSql(db => db.exec(sql(owner, 0))); await assert.rejects(f.factory()); await f.assertPending();
  await f.withSql(async db => {assert.equal(await latest(db), 213n); assert.equal(await scalar(db, sql(owner, 1), ['agent_terminal_queue_pause']), await deployedTrigger()); await db.exec(sql(owner, 2));}); const store = await f.factory(); await store.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(store);
});
test('committed_215_with_replay_failure_recovers_on_reopen_without_repeating_ddl', async () => {
  const owner = 'startup:committed_215_with_replay_failure_recovers_on_reopen_without_repeating_ddl', f = await TerminalStartupFixture.create(213, 4, 'interrupted'); await f.withSql(db => db.exec(sql(owner, 0))); await assert.rejects(f.factory()); await f.assertPending();
  await f.withSql(async db => {assert.equal(await latest(db), 215n); await db.exec(sql(owner, 1));}); const store = await f.factory(); await store.sharedAgentConnection().withGuard(guard => f.assertRecovered(guard.raw)); await closeStore(store);
});
test('altered_deployed_trigger_fails_before_compatibility_ddl_or_replay', async () => {
  const owner = 'startup:altered_deployed_trigger_fails_before_compatibility_ddl_or_replay', f = await TerminalStartupFixture.create(213, 3, 'canceled'); await f.withSql(db => db.exec(sql(owner, 0))); await assert.rejects(f.factory(), /TERMINAL_TRIGGER_MISMATCH/u); assert.equal(await f.withSql(db => latest(db)), 213n); await f.assertPending();
});
test('older_212_v4_pending_terminal_is_not_misrepresented_as_supported_by_the_213_edge', async () => {
  const f = await TerminalStartupFixture.create(212, 4, 'canceled'); await assert.rejects(f.factory()); assert.equal(await f.withSql(db => latest(db)), 212n); await f.assertPending();
});
