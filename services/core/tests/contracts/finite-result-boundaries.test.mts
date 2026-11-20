import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DuplicateMergeSnapshotSerde, type DuplicateMergeSnapshot} from '@research-assistant/workbench-backend-sdk/duplicate-merge';
import type {PreparedDuplicateUndoV1} from '@research-assistant/workbench-backend-sdk/duplicate-undo';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {readingHistory} from '../../src/runtime-plugins/literature-trace/service/reading-history.mts';
import {ContextCatalogResources} from '../../src/runtime-plugins/context-catalog.mts';
import {ContextCatalogReadError} from '../../src/agent/context-catalog.mts';
import {checkPlan} from '../../src/runtime-plugins/literature-duplicate-undo/execute.mts';
import {UndoProblem} from '../../src/runtime-plugins/literature-duplicate-undo/outcome.mts';
import {RequestSerde, type Request} from '../../src/agent/writing-application-commands.mts';
import {fixture as attachmentFixture} from './attachment-pdf-execution-fixture.mts';
import {fixture as resourceFixture} from './duplicate-read-policies-fixture.mts';

test('reading bootstrap returns the same Err envelope as every other reading-history branch', async t => {
  const f = await attachmentFixture(t), owner = new LiteratureTraceService(new RuntimePluginCatalog(f.directory));
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'synthetic_bootstrap_failure', 'synthetic failure');
  native.instanceId = 'instance'; native.requestId = 'request';
  t.mock.method(owner, 'available', () => {throw native;});
  const result = await readingHistory(owner, f.store, f.key, {kind: 'bootstrap', paperId: 'paper', attachmentIds: []});
  assert.ok('Err' in result); assert.ok(isJsonObject(result.Err));
  assert.equal(result.Err.code, 'synthetic_bootstrap_failure'); assert.equal(result.Err.packageKey, f.key);
  assert.equal(result.Err.instanceId, 'instance'); assert.equal(result.Err.requestId, 'request');
  assert.equal(result.Err.paperContextOperation, 'prepare');
});

test('context catalog projects only safe fixed-resource diagnostics and propagates foreign failures', async t => {
  const f = await resourceFixture(t), resources = await ContextCatalogResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  await assert.rejects(resources.searchPapers(f.db, 'synthetic'), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original);
    const value = cause.original.toJSON(); assert.equal(value.phase, 'read'); assert.equal(value.packageKey, f.key);
    assert.equal(value.resourceId, 'literature.context-catalog.papers');
    assert.ok(!('originalSqlFailure' in value)); assert.ok(!('cause' in value));
    assert.ok(!JSON.stringify(value).includes('select ')); return true;
  });
  const foreign = Symbol('foreign'); t.mock.method(f.catalog, 'resource', async () => {throw foreign;});
  await assert.rejects(ContextCatalogResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}}), cause => cause === foreign);
});

test('duplicate undo checks the original after_annotations vector and rejects changed annotation plans', () => {
  const snapshot: DuplicateMergeSnapshot = {candidateId: 'candidate', attachmentIds: [], identifierIds: [], anchorIds: [], addedProjectIds: [], addedTagIds: [], addedProvenanceFields: [], createdReadingState: false, mergedArchivedAt: null,
    classification: {beforeMemberships: [], afterMemberships: [], beforeAssignments: [], afterAssignments: [], nal: {before: [], after: [], before_annotations: [], after_annotations: []}}};
  const snapshotJson = Buffer.from(DuplicateMergeSnapshotSerde.encode(snapshot)).toString('utf8');
  const captured = {operationId: 'operation', survivorItemId: 'survivor', mergedItemId: 'merged', snapshotJson, snapshot};
  const plan: PreparedDuplicateUndoV1 = {snapshotSha256: createHash('sha256').update(snapshotJson).digest('hex'), classification: {
    expectedMembershipsJson: '[]', expectedAssignmentsJson: '[]', deleteAssignments: [], deleteMemberships: [],
    nal: {expectedStatementsJson: '[]', expectedAnnotationsJson: '[]', deleteStatementIds: [], deleteAnnotationIds: []},
  }};
  checkPlan(captured, plan);
  const classification = plan.classification; assert.ok(classification); const nal = classification.nal; assert.ok(nal);
  assert.throws(() => checkPlan(captured, {...plan, classification: {...classification, nal: {...nal, expectedAnnotationsJson: '[null]'}}}), cause => cause instanceof UndoProblem && cause.phase === 'preparation');
});

test('writing application schema retains its original field dictionary and empty checkpoint defaults', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const request: Request = {action: 'prepareRollback', scope: {conversationId: id, manuscriptId: id, proposalId: id, operationId: id}, buffers: [], checkpointVersions: []};
  assert.deepEqual(RequestSerde.decode(RequestSerde.encode(request)), request);
  const {checkpointVersions: _checkpoints, ...withoutCheckpoints} = request;
  assert.deepEqual(RequestSerde.decode(Buffer.from(JSON.stringify(withoutCheckpoints))), request);
});
