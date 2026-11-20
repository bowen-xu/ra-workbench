import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import type {KnowledgeValidationInputV1, KnowledgeValidationDecisionV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import type {RelationAssertionDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import {RelationNodeSummarySerde} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
import {sha256} from '../../src/runtime-plugins/literature-knowledge-promotion/digest.mts';
import {PromotionError, promoted, KnowledgeSql, type KnowledgePolicy} from '../../src/runtime-plugins/literature-knowledge-promotion/index.mts';
import {prepareRelation} from '../../src/runtime-plugins/literature-knowledge-promotion/relation.mts';
import {row, rows, execute} from '../../src/runtime-plugins/literature-knowledge-promotion/read.mts';
import {NativeKnowledgePolicy} from '../../src/runtime-plugins/literature-trace/service/knowledge-policy.mts';
import {commandError, mutationError} from '../../src/runtime-plugins/literature-trace/service/knowledge-failure.mts';
import {AiError} from '../../src/ai/error.mts';
import {KnowledgeError} from '../../src/ai/knowledge-contracts.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {fixture} from './duplicate-read-policies-fixture.mts';

test('knowledge snapshots retain the original fixed SHA-256 byte observations', () => {
  for (const [input, expected] of [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ]) {
    assert.equal(typeof input, 'string'); const bytes = sha256(input ?? '');
    assert.equal(bytes.length, 32); assert.equal(Buffer.from(bytes).toString('hex'), expected);
    assert.deepEqual(sha256(Buffer.from(input ?? '')), bytes);
  }
});

test('promotion variants preserve owner identity and keep failure separate from a policy need', async () => {
  const original = new AiError('TemporaryUnavailable'), need = {kind: 'Knowledge'};
  const failed = PromotionError.Failed(original), paused = PromotionError.Need(need);
  assert.equal(failed.kind, 'Failed'); assert.equal(failed.detail, original); assert.equal(failed.error, original);
  assert.equal(paused.kind, 'Need'); assert.equal(paused.detail, need); assert.equal(paused.need, need);
  assert.throws(() => failed.need, cause => cause === failed);
  assert.throws(() => paused.error, cause => cause === paused);
  const database = new Error('synthetic SQL failure'), knowledge = KnowledgeError.fromDatabase(database);
  await assert.rejects(promoted(() => {throw knowledge;}), cause => {
    assert.ok(cause instanceof PromotionError); assert.equal(cause.error.knowledgeError, knowledge);
    assert.equal(cause.error.knowledgeError?.databaseError, database); return true;
  });
  const unexpected = Symbol('unwind');
  await assert.rejects(promoted(() => {throw unexpected;}), cause => cause === unexpected);
});

test('Native policy pauses retain the original ordinal, SDK input and source replay checks', () => {
  const policy = new NativeKnowledgePolicy(null, 'synthetic source changed');
  const input: KnowledgeValidationInputV1 = {kind: 'identitySnapshot', snapshotSha256: sha256('synthetic')};
  let pause: unknown;
  try {policy.decide(0n, input);} catch (cause) {pause = cause;}
  assert.ok(pause instanceof PromotionError);
  assert.deepEqual(NativeKnowledgePolicy.pause(pause), [0n, input]);
  assert.equal(pause.detail, pause.need);
  policy.remember(input, {kind: 'checked', rejection: null}, {packageKey: 'package', instanceId: 'instance', nativeRequestId: 'request'});
  assert.deepEqual(policy.decide(0n, input), {kind: 'checked', rejection: null});
  assert.throws(() => policy.decide(0n, {kind: 'identitySnapshot', snapshotSha256: sha256('changed')}), cause => {
    assert.ok(cause instanceof PromotionError); const failure = cause.error.nativeWorkflowFailure();
    assert.equal(failure.code, 'plugin_host_source_changed'); assert.equal(failure.packageKey, 'package');
    assert.equal(failure.instanceId, 'instance'); assert.equal(failure.requestId, 'request'); return true;
  });
  for (const value of [{kind: 'Knowledge'}, [0n, {kind: 'unknown'}], [-1n, input], [0n, {kind: 'identitySnapshot', snapshotSha256: [1]}]]) {
    const invalid = PromotionError.Need(value);
    assert.throws(() => NativeKnowledgePolicy.pause(invalid), cause => cause === invalid);
  }
});

test('knowledge conversion propagates foreign failures and retains the original native diagnostics', () => {
  const knowledge = new KnowledgeError('RevisionConflict', 9007199254740993n);
  assert.equal(AiError.fromKnowledge(knowledge).knowledgeError, knowledge);
  for (const cause of [undefined, null, Symbol('unwind'), new Error('foreign'), {kind: 'Database'}]) {
    assert.throws(() => AiError.fromKnowledge(cause), error => error === cause);
  }
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'original_code', 'safe reason').package('package');
  native.instanceId = 'instance'; native.requestId = 'request'; native.operationId = 'operation';
  const ai = new AiError('NativeWorkflow', {code: 'storage_error', failure: native});
  assert.equal(ai.nativeWorkflowFailure(), native); assert.equal(commandError('Relation', ai, 'package'), native);
  assert.equal(mutationError('Relation', ai, 'write', 'unknown', 'package', null), native);
  assert.equal(native.code, 'data_operation_outcome_unknown'); assert.equal(native.relations?.outcome, 'unknown');
  assert.deepEqual([native.packageKey, native.instanceId, native.requestId, native.operationId], ['package', 'instance', 'request', 'operation']);
  const invalid = new AiError('NativeWorkflow', {code: 'incomplete'});
  assert.throws(() => invalid.nativeWorkflowFailure(), cause => cause === invalid);
});

test('knowledge SQL readers retain physical errors and propagate unexpected exceptions', async t => {
  const f = await fixture(t), sql = await KnowledgeSql.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  await f.db.exec("create table source_anchors(id text);insert into source_anchors values('synthetic')");
  assert.deepEqual(await row(f.db, sql, 'knowledge-promotion-anchor-exists.v1.sql', ['synthetic']), [1n]);
  assert.deepEqual(await rows(f.db, sql, 'knowledge-promotion-anchor-exists.v1.sql', ['missing']), [[0n]]);
  await f.db.exec('drop table source_anchors');
  await assert.rejects(row(f.db, sql, 'knowledge-promotion-anchor-exists.v1.sql', ['synthetic']), cause => {
    assert.ok(cause instanceof KnowledgeError); assert.equal(cause.kind, 'Database');
    assert.ok(cause.databaseError instanceof Error); return true;
  });
  const unknown = Symbol('unexpected prepare');
  const prepare = t.mock.method(f.db, 'prepare', () => {throw unknown;});
  await assert.rejects(rows(f.db, sql, 'knowledge-promotion-anchor-exists.v1.sql', []), cause => cause === unknown);
  prepare.mock.restore();
  const run = t.mock.method(f.db, 'run', () => {throw unknown;});
  await assert.rejects(execute(f.db, sql, 'knowledge-promotion-anchor-exists.v1.sql', []), cause => cause === unknown);
  run.mock.restore();
});

test('production relation preflight hashes the same fixed SQL observations before any transaction', async t => {
  const f = await fixture(t), db = await migratedConnection(t);
  const sql = await KnowledgeSql.loadRelation(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  await db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('one','document','原文🧪','now','now'),('two','document','','now','now')");
  const inputs: KnowledgeValidationInputV1[] = [], ordinals: bigint[] = [];
  const policy: KnowledgePolicy<never> = {
    decide(ordinal, input): KnowledgeValidationDecisionV1 {
      assert.equal(db.inTransaction, false); inputs.push(input); ordinals.push(ordinal);
      return input.kind === 'relationNode' ? {kind: 'relationNode', result: {Ok: 'paper'}}
        : input.kind === 'relationRevision' ? {kind: 'relationRevision', rejection: null} : {kind: 'checked', rejection: null};
    },
    async registerSemantic() {assert.fail('relation preflight must not publish a semantic projection');},
  };
  const draft: RelationAssertionDraft = {id: null, projectId: null, subject: {kind: 'paper', id: 'one'}, predicateKind: 'supports',
    object: {kind: 'paper', id: 'two'}, scopeNote: '', anchorId: null, evidenceStance: null, evidenceRationale: null, expectedRevision: null, changeReason: null};
  const prepared = await prepareRelation(db, sql, policy, draft);
  assert.equal(prepared.subject.label, '原文🧪'); assert.equal(prepared.object.label, '未命名文献'); assert.equal(prepared.current, null);
  assert.deepEqual(ordinals, [0n, 1n, 2n, 3n, 4n]);
  const endpoints = inputs.find(input => input.kind === 'relationEndpoints'); assert.ok(endpoints?.kind === 'relationEndpoints');
  assert.equal(endpoints.same, false);
  for (const [digest, node] of [[endpoints.subjectSha256, prepared.subject], [endpoints.objectSha256, prepared.object]] as const) {
    assert.equal(digest.length, 32);
    assert.equal(Buffer.from(digest).toString('hex'), createHash('sha256').update(RelationNodeSummarySerde.encode(node)).digest('hex'));
  }
  assert.equal(db.inTransaction, false);
});
