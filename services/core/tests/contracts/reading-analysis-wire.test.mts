import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AiOverviewProfileContext} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {AiMatrixSynthesisContext} from '@research-assistant/workbench-backend-sdk/generation';
import {AiTaskPreviewSerde, LlmModelRouteDraftSerde, type AiTaskPreview} from '../../src/ai/model.wire.mts';
import {TaskScopeFingerprintSerde} from '../../src/ai/run-repository/preview.wire.mts';

const revision = 9007199254740993n;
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

test('task preview, scope fingerprint and model route codecs preserve wide integers and optional fields', () => {
  const preview: AiTaskPreview = {
    taskKind: 'provider_diagnostic', providerId: 'provider', modelId: 'model', reasoningEffort: 'medium', isCloud: false,
    scopeHash: 'b'.repeat(64), inputItemCount: 1n,
    scopeItems: [{id: 'scope-1', ordinal: 0n, itemKind: 'source', objectId: 'obj', parentObjectId: null, contentSha256: null, objectRevision: revision, snapshotHash: 'c'.repeat(64), createdAt: 'now'}],
    requiresCloudConsent: false, evidencePreview: [], overviewProfile: overview, suggestionCandidateKind: null, matrixSynthesisContext: matrix,
  };
  const decoded = roundTrip(AiTaskPreviewSerde, preview);
  assert.equal(decoded.scopeItems[0]?.objectRevision, revision);
  roundTrip(LlmModelRouteDraftSerde, {routeKind: 'agent_role', routeId: 'default', selection: null});
  roundTrip(TaskScopeFingerprintSerde, {schema_version: 1, task_kind: 'provider_diagnostic', item_snapshot_hashes: ['c'.repeat(64)],
    overview_retry: null, overview_profile: overview, suggestion_candidate_kind: null, matrix_synthesis_context: matrix});
});
