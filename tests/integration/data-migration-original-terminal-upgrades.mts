// Six original storage_migration_tests/terminal_queue_versions.rs tests.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {UserInputSerde} from '@research-assistant/agent-core/user-input';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {database, fileDatabase, migrate, row, snapshot, insertQueue, conversation, terminal, append, checksums, trigger, latest, latestRegistered, unchangedHistory, jsonParse, jsonString, jsonField, randomUUID, integer, sql} from './data-migration-original-terminal-upgrades-fixture.mts';
import type {JsonObject} from './data-migration-original-terminal-upgrades-fixture.mts';
test('real_213_upgrade_preserves_v1_to_v4_payloads_origins_holds_and_claims_after_reopen', async context => {
  const file = await fileDatabase(context, 'terminal-upgrade.sqlite3', 213); let db = file.db; await backfillMigrationChecksums(db); const oldChecksums = await checksums(db), fixtures: {c: string; version: number; paused: boolean; value: JsonObject}[] = [];
  for (let version = 1; version <= 4; version++) for (const paused of [false, true]) {const c = await conversation(db), value = snapshot(c, version, 7n, paused); await insertQueue(db, c, 7n, value); await inputQueue.readChecked(db, c, async () => {}); fixtures.push({c, version, paused, value});}
  await migrate(db); assert.equal(await latest(db), latestRegistered()); assert.deepEqual(await checksums(db), oldChecksums);
  for (const {c, version, paused, value} of fixtures) {
    assert.deepEqual(await row(db, c), [7n, jsonString(value)]); const event = terminal(c, version === 1 ? 'failed' : version === 2 ? 'canceled' : 'interrupted'), batch = randomUUID(); assert.equal(await append(db, c, batch, event), 1n); assert.equal(await append(db, c, batch, event), 1n);
    const expected = structuredClone(value); if (!paused) {expected.revision = 8n; expected.paused = true;} const [revision, stored] = await row(db, c); assert.equal(revision, paused ? 7n : 8n); assert.deepEqual(jsonParse(stored), expected); if (paused) assert.equal(stored, jsonString(value));
    const restored = await inputQueue.readChecked(db, c, async () => {}); assert.equal(restored.paused(), true); assert.equal(restored.preparing(), value.preparing); assert.equal(restored.inputs()[1]?.text, '保留后续输入🙂');
    if (version >= 3) {const tuples = value.user_inputs; assert.ok(Array.isArray(tuples) && Array.isArray(tuples[0])); assert.deepEqual(restored.inputs()[0]?.userInput.map(item => writeShape(UserInputSerde.shape, item)), tuples[0][1]);}
    if (version === 4) {const tail = restored.inputs()[1]; assert.ok(tail); assert.equal(restored.inputPaused(tail.id), true);}
  }
  const frozen: (readonly [string, readonly [bigint, string]])[] = []; for (const {c} of fixtures) frozen.push([c, await row(db, c)]); db = await file.reopen(); await migrate(db); assert.deepEqual(await checksums(db), oldChecksums); for (const [c, expected] of frozen) assert.deepEqual(await row(db, c), expected); assert.equal(await integer(db, sql('versions:real_213_upgrade_preserves_v1_to_v4_payloads_origins_holds_and_claims_after_reopen', 0)), 0n);
});
test('original_213_rejects_v3_v4_terminals_then_215_commits_the_same_original_batch', async context => {
  const db = await database(context, 213);
  for (const version of [3, 4]) {const c = await conversation(db), value = snapshot(c, version, 7n, false); await insertQueue(db, c, 7n, value); const event = terminal(c, 'failed'), batch = randomUUID(); await assert.rejects(append(db, c, batch, event)); assert.deepEqual(await row(db, c), [7n, jsonString(value)]); await unchangedHistory(db, c);}
  for (const version of [3, 4]) {const db = await database(context, 213), c = await conversation(db), value = snapshot(c, version, 7n, false); await insertQueue(db, c, 7n, value); const event = terminal(c, 'failed'), batch = randomUUID(); await assert.rejects(append(db, c, batch, event)); await migrate(db); assert.equal(await append(db, c, batch, event), 1n); const stored = jsonParse((await row(db, c))[1]); assert.equal(jsonField(stored, 'revision'), 8n); assert.equal(jsonField(stored, 'paused'), true); for (const field of ['inputs', 'origins', 'user_inputs', 'paused_inputs', 'preparing']) assert.deepEqual(jsonField(stored, field), value[field]);}
});
test('unsupported_or_bad_headers_and_unpaused_revision_overflow_abort_the_entire_terminal', async context => {
  const db = await database(context), maximum = 9223372036854775807n;
  for (let index = 0; index < 9; index++) {const c = await conversation(db), revision = index === 8 ? maximum : 7n, value = snapshot(c, 4, revision, false); switch (index) {case 0: value.version = 5n; break; case 1: value.version = null; break; case 2: delete value.version; break; case 3: value.conversation = randomUUID(); break; case 4: value.revision = 6n; break; case 5: value.paused = 'false'; break; case 6: value.paused = null; break; case 7: delete value.paused; break;}
    await insertQueue(db, c, revision, value); const before = await row(db, c); await assert.rejects(append(db, c, randomUUID(), terminal(c, 'canceled'))); assert.deepEqual(await row(db, c), before); await unchangedHistory(db, c);
  }
  const c = await conversation(db), value = snapshot(c, 4, maximum, true); await insertQueue(db, c, maximum, value); await append(db, c, randomUUID(), terminal(c, 'interrupted')); assert.deepEqual(await row(db, c), [maximum, jsonString(value)]);
});
test('completed_terminal_leaves_queue_unchanged_and_absent_queue_retains_original_pause_default', async context => {
  const db = await database(context); for (let version = 1; version <= 4; version++) {const c = await conversation(db), value = snapshot(c, version, 7n, false); await insertQueue(db, c, 7n, value); await append(db, c, randomUUID(), terminal(c, 'completed')); assert.deepEqual(await row(db, c), [7n, jsonString(value)]);}
  const c = await conversation(db); await append(db, c, randomUUID(), terminal(c, 'failed')); const [revision, raw] = await row(db, c), value = jsonParse(raw); assert.equal(revision, 1n); assert.equal(jsonField(value, 'version'), 1n); assert.equal(jsonField(value, 'paused'), true); assert.deepEqual(jsonField(value, 'inputs'), []); assert.equal(jsonField(value, 'preparing'), null);
});
test('failed_215_registration_restores_deployed_trigger_checksum_and_queue_before_reopen', async context => {
  const file = await fileDatabase(context, 'failed-upgrade.sqlite3', 213); let db = file.db; await backfillMigrationChecksums(db); const oldChecksums = await checksums(db), originalTrigger = await trigger(db), c = await conversation(db), value = snapshot(c, 4, 7n, false); await insertQueue(db, c, 7n, value);
  const owner = 'versions:failed_215_registration_restores_deployed_trigger_checksum_and_queue_before_reopen'; await db.exec(sql(owner, 0)); await assert.rejects(migrate(db)); assert.equal(await latest(db), 213n); assert.equal(await trigger(db), originalTrigger); assert.deepEqual(await checksums(db), oldChecksums); assert.deepEqual(await row(db, c), [7n, jsonString(value)]); assert.equal(await integer(db, sql(owner, 1)), 0n);
  db = await file.reopen(); assert.equal(await trigger(db), originalTrigger); await db.exec(sql(owner, 2)); await migrate(db); assert.equal(await latest(db), latestRegistered()); assert.deepEqual(await checksums(db), oldChecksums); await append(db, c, randomUUID(), terminal(c, 'failed')); assert.equal((await row(db, c))[0], 8n);
});
test('a_pause_update_trigger_failure_rolls_back_queue_history_and_original_batch_receipt', async context => {
  const db = await database(context), c = await conversation(db), value = snapshot(c, 4, 7n, false); await insertQueue(db, c, 7n, value); const before = await row(db, c), event = terminal(c, 'failed'), batch = randomUUID(), owner = 'versions:a_pause_update_trigger_failure_rolls_back_queue_history_and_original_batch_receipt'; await db.exec(sql(owner, 0)); await assert.rejects(append(db, c, batch, event)); assert.deepEqual(await row(db, c), before); await unchangedHistory(db, c); await db.exec(sql(owner, 1)); assert.equal(await append(db, c, batch, event), 1n); assert.equal((await row(db, c))[0], 8n);
});
