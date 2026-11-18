/** Original tests/write_runtime.rs all eight cases and stateful policy/settlement helpers. Source-only. */
import test from 'node:test'; import assert from 'node:assert/strict'; import {join} from 'node:path';
import type {AiEvidenceBundle} from '../../../src/ai/candidate-contracts.mts';
import {AiError} from '../../../src/ai/error.mts';
import {Flow, Failure, FailureCause} from '../../../src/ai/structured-resource-validation/flow.mts';
import type {StructuredPolicy, ValidationSources} from '../../../src/ai/structured-resource-validation.mts';
import {BoundaryError, type HbsNeed, type HbsSources} from '../../../src/hbs-storage/boundary.mts';
import {getDraft} from '../../../src/structured-resources/repository.mts';
import {WriteResultSerde} from '../../../src/structured-resources/model.mts';
import {Database} from '../../../src/data-interface/database.mts';
import {runMut} from '../../../src/data-interface/guarded-transaction.mts';
import {commitWith} from '../../../src/hbs-storage/index.mts';
import * as preservation from '../../../src/hbs-storage/preservation.mts';
import {installAuthorizer} from './write-runtime-authorizer-node.mts';
import type {InstallAuthorizer} from './write-runtime-authorizer-contract.mts';
import {database, directory, template, draft, structured as s, sql, count, json, parse, object, at, failure, type Connection, type JsonValue} from './remaining-original-fixture.mts';
class Policy implements StructuredPolicy<HbsNeed> {
  ready = false; calls = 0; origin = false; technical = false; reject = false;
  async validate(_kind: string, _value: JsonValue, _evidence: AiEvidenceBundle): Promise<JsonValue> {throw new Error('template cannot consume overview validation');}
  async validateEditableTemplate(value: JsonValue): Promise<JsonValue> {
    this.calls++;
    if (!this.ready) throw Flow.need({kind: 'editableTemplate', slot: 0n, input: {candidateJson: json(value)}} satisfies HbsNeed);
    if (this.technical) throw Flow.fail(new Failure(new AiError('InvalidInput', '来源读取尚未完成'), FailureCause.SourceReadUnavailable));
    if (this.reject) throw Flow.fail(new Failure(new AiError('InvalidInput', 'synthetic template domain rejection'), this.origin ? FailureCause.NativeRejection({packageKey: 'fixture-package-key', instanceId: 'fixture-instance', nativeRequestId: 'fixture-native:1'}) : FailureCause.Original));
    return value;
  }
}
class Sources implements HbsSources<HbsNeed, Policy> {
  policy = new Policy(); reading = 0;
  policyOnly(): Policy {return this.policy;}
  require(): ValidationSources<Policy> {this.reading++; throw Flow.need({kind: 'sources'} satisfies HbsNeed);}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
function target(db: Connection): Promise<s.Resource> {return s.createTemplate(db, 'runtime-template', 'create-runtime-template', 'test-conversation');}
function operationCount(db: Connection, table: 'intent' | 'operation' | 'receipt', request: string): Promise<bigint> {return count(db, sql('write-runtime', {intent: 0, operation: 1, receipt: 2}[table]), [request]);}
async function counts(db: Connection, request: string): Promise<bigint[]> {return [await operationCount(db, 'intent', request), await operationCount(db, 'operation', request), await operationCount(db, 'receipt', request)];}
async function boundary(action: () => Promise<unknown>, kind: 'pause' | 'failure'): Promise<BoundaryError<HbsNeed, s.Error>> {const error = await failure(action); assert.ok(error instanceof BoundaryError); assert.equal(error.kind, kind); return error;}
test('runtime_template_pause_preserves_durable_raw_and_exact_intent_then_publishes_once', async t => {
  const db = await database(t), resource = await target(db), input = draft(resource.id, template(), 'runtime-template-write'), sources = new Sources();
  const paused = (await boundary(() => s.writeWith(sources, db, structuredClone(input)), 'pause')).pause; assert.equal(paused.outcome(), 'rolledBack'); assert.equal(db.inTransaction, false); assert.equal(paused.need().kind, 'editableTemplate');
  const staged = (await getDraft(db, resource.id, input.conversationId))!; assert.equal(staged.content, input.content); assert.equal((await s.get(db, resource.id)).revision, 0n); assert.deepEqual(await counts(db, input.requestId), [1n, 0n, 0n]);
  sources.policy.ready = true; const applied = await s.writeWith(sources, db, structuredClone(input)); assert.equal(applied.status, 'applied'); assert.equal(applied.resource.revision, 1n); assert.equal(applied.validationOrigin, null); assert.equal(await operationCount(db, 'intent', input.requestId), 1n); assert.equal(await operationCount(db, 'receipt', input.requestId), 1n);
  const calls = sources.policy.calls; sources.policy.ready = false; const replay = await s.writeWith(sources, db, structuredClone(input)); assert.equal(s.encode(replay, WriteResultSerde), s.encode(applied, WriteResultSerde)); assert.equal(calls, sources.policy.calls); assert.equal(sources.reading, 0);
  input.content += ' '; await boundary(() => s.writeWith(sources, db, input), 'failure'); assert.equal(calls, sources.policy.calls);
});
test('runtime_template_domain_invalid_origin_is_persisted_only_when_consumed', async t => {
  const db = await database(t), resource = await target(db), input = draft(resource.id, '{"kind":"reading_template_v1","schemaVersion":1,"name":"invalid","fields":[]}', 'invalid-native-template'), sources = new Sources(); sources.policy.ready = true; sources.policy.origin = true; sources.policy.reject = true;
  const invalid = await s.writeWith(sources, db, structuredClone(input)); assert.equal(invalid.status, 'invalid'); assert.equal(invalid.errors[0]!.code, 'invalid_content'); assert.equal(invalid.errors[0]!.path, '$'); assert.equal(invalid.receipt, null); assert.equal(invalid.draft!.content, input.content);
  const origin = invalid.validationOrigin!; assert.equal(origin.requestId, input.requestId); assert.equal(origin.nativeRequestId, 'fixture-native:1'); const wire = parse(s.encode(invalid, WriteResultSerde)); assert.equal(Object.keys(object(at(wire, 'validationOrigin'))).length, 4);
  const legacyWire = structuredClone(wire); delete object(legacyWire).validationOrigin; const legacy = WriteResultSerde.decode(Buffer.from(json(legacyWire))); assert.equal(legacy.validationOrigin, null); assert.equal(Object.hasOwn(object(parse(s.encode(legacy, WriteResultSerde))), 'validationOrigin'), false);
  sources.policy.ready = false; const calls = sources.policy.calls, replay = await s.writeWith(sources, db, input); assert.equal(s.encode(replay, WriteResultSerde), s.encode(invalid, WriteResultSerde)); assert.equal(calls, sources.policy.calls); assert.equal(sources.reading, 0);
});
async function assertUncertainWriteKeepsStageAndFencesOwner(t: import('node:test').TestContext, denyCommit: boolean): Promise<void> {
  const root = await directory(t), path = join(root, 'uncertain-template.sqlite'), log = join(root, 'log'), connection = await database(t, path), resource = await target(connection), input = draft(resource.id, template(), 'uncertain-template-write');
  const databaseOwner = await Database.open(connection, log), sources = new Sources(); sources.policy.ready = denyCommit;
  const guard = await databaseOwner.lock();
  try {
    let commits = 0; const bind: InstallAuthorizer = installAuthorizer;
    bind(guard.raw, action => {
      // Exact pinned rusqlite 0.37 SQLite COMMIT/END -> TransactionOperation::Unknown.
      if (action.kind === 'transaction' && action.operation === 'unknown' && denyCommit) return commits++ === 0 ? 'allow' : 'deny';
      if (action.kind === 'transaction' && action.operation === 'rollback' && !denyCommit) return 'deny';
      return 'allow';
    });
    const result = await runMut(guard, async db => {
      let value: {ok: true; value: s.WriteResult} | {ok: false; error: unknown}; try {value = {ok: true, value: await s.writeWith(sources, db, structuredClone(input))};} catch (error) {value = {ok: false, error};}
      const recovery = db.inTransaction || (!value.ok && value.error instanceof BoundaryError && value.error.kind === 'failure' && value.error.failure.needsRecovery()); return {value, unknown: recovery};
    });
    assert.equal(result.ok, false); if (result.ok) assert.fail('uncertain settlement cannot return success or Need'); assert.ok(result.error instanceof BoundaryError); assert.equal(result.error.kind, 'failure'); const failure = result.error.failure;
    assert.equal(failure.outcome, 'unknown'); assert.equal(failure.rollbackError !== null, !denyCommit); assert.equal(guard.raw.inTransaction, true);
  } finally {await guard[Symbol.asyncDispose]();}
  await failure(() => databaseOwner.lock());
  // Original drop(Database) closes the fenced owner and SQL before reopening the pair.
  await databaseOwner.owner!.close(false); await connection.close();
  const reopenedConnection = await database(t, path), reopened = await Database.open(reopenedConnection, log), reopenedGuard = await reopened.lock();
  try {assert.equal((await s.get(reopenedGuard.raw, resource.id)).revision, 0n); const staged = (await getDraft(reopenedGuard.raw, resource.id, input.conversationId))!; assert.equal(staged.content, input.content); assert.deepEqual(await counts(reopenedGuard.raw, input.requestId), [1n, 0n, 0n]);}
  finally {await reopenedGuard[Symbol.asyncDispose](); await reopened.shutdown(); await reopened.owner!.close(false);}
}
test('runtime_template_denied_pause_rollback_preserves_durable_stage_and_blocks_owner', async t => {await assertUncertainWriteKeepsStageAndFencesOwner(t, false);});
test('runtime_template_denied_publication_commit_preserves_durable_stage_and_blocks_owner', async t => {await assertUncertainWriteKeepsStageAndFencesOwner(t, true);});
test('runtime_template_malformed_and_stale_results_do_not_wait_for_unused_policy', async t => {
  const db = await database(t), resource = await target(db), sources = new Sources(), bad = await s.writeWith(sources, db, draft(resource.id, '{invalid', 'malformed-runtime'));
  assert.equal(bad.errors[0]!.code, 'invalid_json'); assert.equal(bad.validationOrigin, null); assert.equal(sources.policy.calls, 0); const stale = draft(resource.id, template(), 'stale-runtime'); stale.expectedRevision = 19n;
  const result = await s.writeWith(sources, db, stale); assert.equal(result.status, 'conflict'); assert.equal(result.errors[0]!.code, 'revision_conflict'); assert.equal(result.validationOrigin, null); assert.equal(sources.reading, 0);
});
test('runtime_template_technical_checked_does_not_become_domain_invalid_or_publication_fallback', async t => {
  const db = await database(t), resource = await target(db), input = draft(resource.id, template(), 'technical-runtime'), sources = new Sources(); sources.policy.ready = true; sources.policy.technical = true;
  const failed = (await boundary(() => s.writeWith(sources, db, structuredClone(input)), 'failure')).failure; assert.equal(failed.failure.cause.kind, 'sourceReadUnavailable'); assert.equal(failed.outcome, 'rolledBack'); assert.equal(db.inTransaction, false); assert.deepEqual(await counts(db, input.requestId), [1n, 0n, 0n]);
  const staged = (await getDraft(db, resource.id, input.conversationId))!; assert.equal(staged.content, input.content); assert.deepEqual(staged.errors, []);
});
test('runtime_publication_sql_failure_reuses_original_durable_draft_fallback', async t => {
  const db = await database(t), resource = await target(db), input = draft(resource.id, template(), 'runtime-sql-failure'); await db.exec(sql('write-runtime', 3)); const sources = new Sources(); sources.policy.ready = true;
  const result = await s.writeWith(sources, db, structuredClone(input)); assert.equal(result.status, 'invalid'); assert.equal(result.errors[0]!.code, 'storage_error'); assert.equal(result.receipt, null); assert.equal(result.validationOrigin, null); assert.equal((await s.get(db, resource.id)).revision, 0n); assert.equal(await operationCount(db, 'operation', input.requestId), 1n); assert.equal(await operationCount(db, 'receipt', input.requestId), 0n);
  await db.exec(sql('write-runtime', 4)); input.requestId = 'runtime-sql-retry'; input.expectedDraftRevision = result.draft!.revision; const applied = await s.writeWith(sources, db, input); assert.equal(applied.status, 'applied'); assert.equal(applied.resource.revision, 1n);
});
test('runtime_template_hbs_saved_baseline_and_preservation_use_policy_without_reading_sources', async t => {
  const db = await database(t), resource = await target(db), sources = new Sources(); sources.policy.ready = true; const input = draft(resource.id, template(), 'hbs-template-first'); input.editorKind = 'human'; const result = await s.writeWith(sources, db, input), content = result.resource.content!.some;
  const checkpoint = {format: 1n, kind: 'structured', observed: {version: 1n, saved: content, baseline: content}, content, ancestor: content, reviewAncestor: content, baselineAncestor: content, ordinary: []};
  const saved = await preservation.saveWith(sources, db, 'structured', resource.id, structuredClone(checkpoint)), reopened = await preservation.readWith(sources, db, 'structured', resource.id);
  assert.equal(at(saved, 'revision'), 1n); assert.deepEqual(reopened, checkpoint); assert.equal(sources.reading, 0); assert.equal(sources.policy.calls, 13);
  const receipt = await commitWith(sources, db, 'structured', resource.id, {id: 'template-hbs-commit', expectedVersion: 1n, saved: structuredClone(content), baseline: content}); assert.equal(at(receipt, 'type'), 'receipt'); assert.equal(sources.reading, 0);
});
