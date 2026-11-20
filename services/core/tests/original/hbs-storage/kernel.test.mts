// Original hbs_storage/kernel_tests.rs assertions, c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {commitWith, read} from '../../../src/hbs-storage/index.mts'; import * as preservation from '../../../src/hbs-storage/preservation.mts';
import {BoundaryError} from '../../../src/hbs-storage/boundary.mts';
import {Sources, seeded, database, request, checkpoint, assertRejected} from './kernel/fixture.mts';
import {at, object, count} from './fixture.mts';
test('source_requirement_is_after_receipt_and_cas_but_before_null_preservation', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seeded(db), sources = new Sources(); sources.ready = false;
  const nulls = {format: 1n, kind: 'structured', observed: {version: 0n, saved: null, baseline: null}, content: null, ancestor: null, reviewAncestor: null, baselineAncestor: null, ordinary: []}, changes = db.totalChanges;
  await assert.rejects(preservation.saveWith(sources, db, 'structured', id, nulls), error => {assert.ok(error instanceof BoundaryError && error.kind === 'pause'); assert.equal(error.pause.outcome(), 'rolledBack'); assert.equal(error.pause.need().kind, 'sources'); return true;});
  assert.equal(db.inTransaction, false); assert.equal(db.totalChanges, changes); assert.equal(sources.policy.calls, 0n);
  sources.ready = true; await preservation.saveWith(sources, db, 'structured', id, nulls); assert.equal(sources.policy.calls, 0n);
  const input = request(before), result = await commitWith(sources, db, 'structured', id, input); sources.ready = false; const requires = sources.requires, afterChanges = db.totalChanges;
  assert.deepEqual(await commitWith(sources, db, 'structured', id, input), result); assert.equal(sources.requires, requires); assert.equal(db.totalChanges, afterChanges);
  assert.equal(at(await commitWith(sources, db, 'structured', id, {...request(before), id: 'stale'}), 'type'), 'conflict'); assert.equal(sources.requires, requires);
  await assert.rejects(commitWith(sources, db, 'structured', id, {...input, saved: null}), error => {assert.ok(error instanceof BoundaryError && error.kind === 'failure'); assert.ok(error.failure.failure.error.startsWith('MODEL_REQUEST_ID_REUSED')); return true;}); assert.equal(sources.requires, requires);
});
test('later_baseline_pause_has_no_business_write_and_retry_commits_only_once', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seeded(db), input = request(before), sources = new Sources(); sources.policy.pauseAt = 1n; const changes = db.totalChanges;
  await assert.rejects(commitWith(sources, db, 'structured', id, input), error => {assert.ok(error instanceof BoundaryError && error.kind === 'pause'); assert.equal(error.pause.outcome(), 'rolledBack'); const need = error.pause.need(); assert.equal(need.kind, 'structured'); assert.equal(need.slot, 1n); return true;});
  assert.equal(sources.policy.calls, 2n); assert.equal(db.inTransaction, false); assert.equal(db.totalChanges, changes); assert.deepEqual(await read(db, 'structured', id), before); assert.equal(await count(db, 'select count(*) from hbs_commit_receipts'), 0n);
  sources.policy.calls = 0n; sources.policy.pauseAt = null; const result = await commitWith(sources, db, 'structured', id, input); assert.equal(at(result, 'snapshot', 'version'), input.expectedVersion + 1n);
  const afterChanges = db.totalChanges; sources.ready = false; assert.deepEqual(await commitWith(sources, db, 'structured', id, input), result); assert.equal(db.totalChanges, afterChanges); assert.equal(await count(db, 'select count(*) from hbs_commit_receipts'), 1n);
});
test('native_origin_survives_saved_baseline_retained_and_preservation_wrappers', async t => {
  for (const [rejectAt, prefix, retained] of [[0n, 'MODEL_INVALID_DOCUMENT', false], [1n, 'MODEL_INVALID_BASELINE', false], [0n, 'MODEL_INVALID_DOCUMENT', true]] as const) {
    const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seeded(db), input = request(before), sources = new Sources();
    if (retained) object(input.saved).retainedFields = [{field: 'old', status: 'filled', statements: [{id: 'r', text: 'retained', epistemicRole: 'uncertain', evidenceItemIds: []}]}];
    sources.policy.rejectAt = rejectAt; const changes = db.totalChanges;
    await assert.rejects(commitWith(sources, db, 'structured', id, input), error => {assertRejected(error, prefix); return true;}); assert.equal(db.totalChanges, changes); assert.deepEqual(await read(db, 'structured', id), before);
  }
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seeded(db), sources = new Sources(); sources.policy.rejectAt = 0n; const changes = db.totalChanges;
  await assert.rejects(preservation.saveWith(sources, db, 'structured', id, checkpoint(before, at(before, 'saved'))), error => {assertRejected(error, 'MODEL_RECOVERY_INVALID'); return true;}); assert.equal(db.totalChanges, changes);
});
test('actual_none_source_sql_failure_keeps_technical_cause_before_pure_policy', async t => {
  const db = await database(); t.after(async () => {if (db.open) await db.close();}); const [id, before] = await seeded(db), sources = new Sources(); assert.ok('authorizer' in db && typeof db.authorizer === 'function'); db.authorizer({default: 'allow', deny: [{action: sqlite3.READ, arg1: 'paper_context_snapshots'}]});
  await assert.rejects(commitWith(sources, db, 'structured', id, request(before)), error => {assert.ok(error instanceof BoundaryError && error.kind === 'failure'); const f = error.failure; assert.ok(f.failure.error.includes('无法读取文献来源')); assert.equal(f.failure.cause.kind, 'sourceReadUnavailable'); assert.equal(f.outcome, 'rolledBack'); return true;});
  assert.equal(sources.policy.calls, 0n); assert.equal(db.inTransaction, false);
});
