import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SerdeError, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import type {PaperAiReadingContextItem, PaperAiReadingRegion} from '@research-assistant/workbench-backend-sdk/paper-context';
import type {AiOverviewProfileContext} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {AiMatrixSynthesisContext} from '@research-assistant/workbench-backend-sdk/generation';
import {PaperAiReadingPrepareResultSerde, PaperContextSnapshotSerde, SourceLocationSerde} from '../../src/ai/paper-reading-contracts.wire.mts';
import {AiTaskPreviewSerde, LlmModelRouteDraftSerde, type AiTaskPreview} from '../../src/ai/model.wire.mts';
import {TaskScopeFingerprintSerde} from '../../src/ai/run-repository/preview.wire.mts';

const revision = 9007199254740993n;
const regions: readonly PaperAiReadingRegion[] = [{pageIndex: 3, rect: {x: 0.125, y: 0.25, width: 0.5, height: 0.125}}];
const item: PaperAiReadingContextItem = {id: 'item', paperId: 'paper', attachmentId: 'attachment', contentSha256: 'a'.repeat(64),
  parseRunId: 'parse', rawRef: '#/tables/0', kind: 'table', label: '表格 🧪', pageIndex: 3, regions, charspan: [1, 5],
  sourceTextHash: null, text: '来源正文', tableJson: {some: {revision, rows: [['甲', '乙']]}}};
const modelSelection = {providerId: 'provider', modelId: 'model', reasoningEffort: 'medium'};
const overview: AiOverviewProfileContext = {paperId: 'paper', selectionRevision: revision,
  profileRefs: [{profileId: 'profile', profileVersion: revision}], fieldKinds: ['summary'],
  paperTemplate: {reference: {templateResourceId: 'template', templateResourceRevision: revision},
    fields: [{id: 'summary', title: '概括', question: '论点是什么？', claimIds: ['claim'], color: null}]}};
const matrix: AiMatrixSynthesisContext = {projectId: 'project', matrixId: 'matrix', matrixRevision: revision,
  viewKind: 'synthesis', title: '对照', scopeNote: '限定范围',
  inputs: [{objectKind: 'candidate', objectId: 'candidate', objectRevision: revision, selectionReason: 'selected'}], evidenceAnchorIds: ['anchor']};

function roundTrip<T>(serde: Serde<T>, value: T): T {
  const decoded = serde.decode(serde.encode(value));
  assert.deepEqual(decoded, value);
  return decoded;
}

test('reading preparation encodes real session, context, image and model SDK values', () => {
  const decoded = roundTrip(PaperAiReadingPrepareResultSerde, {
    session: {id: 'session', paperId: 'paper', contextSnapshotId: 'snapshot', attachmentIds: ['attachment'], parseRunIds: ['parse'],
      providerId: 'provider', modelId: 'model', reasoningEffort: null, bootstrapKind: 'workflow', sourceWorkflowId: 'workflow',
      sourceWorkflowRevision: revision, bootstrapHash: 'b'.repeat(64), conceptRetrievalDefault: false, title: '阅读', status: 'idle', createdAt: 'created', updatedAt: 'updated'},
    attachmentStatuses: [{attachmentId: 'attachment', displayName: '论文.pdf', contentSha256: 'a'.repeat(64), parseRunId: 'parse', parseStatus: 'available'}],
    contextItems: [item], imageRequests: [{contextItemId: 'item', attachmentId: 'attachment', pageIndex: 3, regions, label: null}],
    textItemCount: revision, tableItemCount: 1n, pictureItemCount: 0n, model: modelSelection,
  });
  assert.equal(decoded.session?.sourceWorkflowRevision, revision);
  assert.equal(decoded.textItemCount, revision);
  assert.deepEqual(decoded.contextItems[0]?.tableJson, item.tableJson);
});

test('snapshot, source location and reading handoff retain nested regions and original message values', () => {
  const {paperId: _paperId, ...snapshotItem} = item;
  roundTrip(PaperContextSnapshotSerde, {id: 'snapshot', paperId: 'paper', contextHash: 'hash', contextSchemaVersion: revision,
    attachments: [{attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', ordinal: revision}],
    items: [{...snapshotItem, imageContentSha256: null}], createdAt: 'created'});
  roundTrip(SourceLocationSerde, {sourceId: 'source', id: 'item', attachmentId: 'attachment', regions});
});

test('task preview and scope fingerprint preserve SDK template flattening, matrix inputs and evidence identity', () => {
  const preview: AiTaskPreview = {taskKind: 'overview', providerId: 'provider', modelId: 'model', reasoningEffort: null,
    isCloud: true, scopeHash: 'scope-hash', inputItemCount: revision, requiresCloudConsent: true,
    scopeItems: [{id: 'scope', ordinal: revision, itemKind: 'paper', objectId: 'paper', parentObjectId: null,
      contentSha256: 'a'.repeat(64), objectRevision: revision, snapshotHash: 'snapshot-hash', createdAt: 'created'}],
    evidencePreview: [{citationKey: 'cite', anchorId: 'anchor', paperTitle: '论文', attachmentId: 'attachment', contentSha256: 'a'.repeat(64),
      pageIndex: revision, pageLabel: null, quoteExact: '原文', contextText: '上下文', relationKind: 'supports'}],
    overviewProfile: overview, suggestionCandidateKind: null, matrixSynthesisContext: matrix};
  roundTrip(AiTaskPreviewSerde, preview);
  const wire = Buffer.from(AiTaskPreviewSerde.encode(preview)).toString();
  assert.match(wire, /"templateResourceRevision":9007199254740993/);
  assert.equal(wire.includes('"reference"'), false);
  assert.equal(wire.includes('"reasoningEffort"'), false);
  roundTrip(TaskScopeFingerprintSerde, {schema_version: 1, task_kind: 'overview', item_snapshot_hashes: ['snapshot-hash'],
    overview_retry: {candidateId: 'candidate', baseRevision: revision, targetFields: ['summary']}, overview_profile: overview,
    suggestion_candidate_kind: null, matrix_synthesis_context: matrix});
});

test('model route selection keeps the shared strict model draft and optional semantics', () => {
  roundTrip(LlmModelRouteDraftSerde, {routeKind: 'fixed', routeId: 'route', selection: modelSelection});
  roundTrip(LlmModelRouteDraftSerde, {routeKind: 'auto', routeId: 'route', selection: null});
  assert.throws(() => LlmModelRouteDraftSerde.decode(Buffer.from('{"routeKind":"fixed","routeId":"route","selection":{"providerId":"provider","modelId":"model","unknown":true}}')), SerdeError);
});
