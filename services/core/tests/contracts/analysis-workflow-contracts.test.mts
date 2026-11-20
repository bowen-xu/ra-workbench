import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue, decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import type {SubmissionSkill} from '@research-assistant/agent-core/skills';
import {AiError, AiCommandError} from '../../src/ai/error.mts';
import {PaperContextSnapshot} from '../../src/ai/paper-reading-contracts.mts';
import type {PaperAnalysisWorkflow} from '../../src/ai/paper-analysis-contracts.mts';
import {StorageError} from '../../src/storage/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import * as errors from '../../src/runtime-plugins/literature-analysis/workflow-failure.mts';
import {Error as HistoryError} from '../../src/runtime-plugins/literature-analysis/failure.mts';
import {submission, type SharedFacts} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/attempt/source.mts';
import {recoverStartupCandidates} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/recovery.mts';

function workflow(): PaperAnalysisWorkflow {return {id: randomUUID(), activeClientRequestId: null, conversationId: randomUUID(), paperId: 'paper', contextSnapshotId: 'snapshot', status: 'running', providerId: 'synthetic', modelId: 'model', reasoningEffort: null, promptSetVersion: 'synthetic', activeTurnKind: 'paper_overview', revision: 1n, supersedesWorkflowId: null, createdAt: 'synthetic', updatedAt: 'synthetic', completedAt: null, turns: []};}

test('analysis wire failures keep native identities, settlement and safe diagnostics through command conversion', () => {
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'synthetic_failure', 'synthetic failure');
  native.packageKey = 'a'.repeat(64); native.instanceId = 'instance'; native.requestId = 'request'; native.exitCode = 7;
  const wire = errors.identify(errors.native(native, 'execution', 'unknown'), 'workflow', 'fallback');
  errors.annotate(wire, 'workflow', 'postcommit-read', 'committed');
  const value = AiCommandError.fromAnalysisWorkflow(wire).toJSON();
  assert.equal(value.code, 'synthetic_failure'); assert.equal(value.workflowId, 'workflow');
  assert.equal(value.analysisWorkflowOutcome, 'committed');
  assert.ok(isJsonObject(value.nativeFailure)); assert.equal(value.nativeFailure.packageKey, native.packageKey);
  assert.equal(value.nativeFailure.nativeRequestId, 'request'); assert.equal(value.nativeFailure.phase, 'postcommit-read');
  assert.deepEqual(decodeJsonValue(encodeJsonValue(value)), value);
  const history = HistoryError.technical('synthetic_failure', 'synthetic history').intoWire({kind: 'get', workflowId: 'workflow'}, 'b'.repeat(64));
  assert.equal(AiCommandError.fromAnalysisWorkflow(history).toJSON().workflowId, 'workflow');
  const original = errors.original(new AiError('InvalidInput', 'synthetic refusal'), 'validation', 'notStarted');
  assert.equal(original.nativeFailure, null); assert.equal(original.code, 'invalid_input');
});

test('analysis command boundary rejects non-JSON details without exposing the original object', () => {
  for (const value of [undefined, new Error('PRIVATE_INPUT'), {code: 'synthetic', message: 'PRIVATE_INPUT', invalid: () => undefined}]) {
    const error = AiCommandError.fromAnalysisWorkflow(value);
    assert.equal(error.code(), 'plugin_host_response_mismatch'); assert.ok(!JSON.stringify(error.toJSON()).includes('PRIVATE_INPUT'));
  }
  const exact = AiCommandError.fromAnalysisWorkflow({code: 'synthetic', message: 'synthetic', revision: 18446744073709551615n});
  assert.equal(exact.toJSON().revision, 18446744073709551615n);
});

test('analysis attempt uses canonical structured input and model contracts with explicit skill fallback', () => {
  const flow = workflow(), attempt = randomUUID();
  const snapshot = new PaperContextSnapshot('snapshot', flow.paperId, 'c'.repeat(64), 1n, [], [], 'synthetic');
  const facts: SharedFacts = {snapshot, witness: {hashRows: [], header: [], attachments: [], items: []}, grants: [], prompt: null};
  const identity = {environment_id: 'synthetic', source_id: 'skill', revision: 'd'.repeat(64)};
  const skill: SubmissionSkill = {descriptor: {identity, name: 'synthetic-skill', description: 'synthetic', allow_implicit_invocation: true}, explicit: true};
  const prompt = {text: 'Synthetic', userInput: [{type: 'text' as const, text: 'Synthetic', textElements: []}]};
  const [conversation, request, input] = submission(flow, attempt, facts, [], prompt, [[skill, {...skill, explicit: false}], [], []]);
  assert.equal(conversation, flow.conversationId); assert.equal(request, attempt);
  assert.deepEqual(input.userInput, [...prompt.userInput, {type: 'skill', name: skill.descriptor.name, identity}]);
  assert.deepEqual(input.model, {providerId: flow.providerId, modelId: flow.modelId, revision: null});
  assert.deepEqual(SubmissionInputSerde.decode(SubmissionInputSerde.encode(input)), input);
  const selected = {type: 'mention' as const, name: 'file', target: {kind: 'file' as const, sourceId: 'source', resourceId: 'resource', sourceUrl: null, revision: 'revision'}};
  const [, , explicit] = submission(flow, attempt, facts, [], prompt, [[skill], [], [selected]]);
  assert.deepEqual(explicit.userInput, [...prompt.userInput, selected]);
});

test('analysis startup failure preserves the selected native cause at the storage boundary', async t => {
  const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();});
  const owner = new LiteratureTraceService(new RuntimePluginCatalog(null)), native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'synthetic_stopped', 'synthetic stopped');
  native.requestId = 'request'; t.mock.method(owner, 'available', () => {throw native;});
  await assert.rejects(recoverStartupCandidates(owner, db, 'a'.repeat(64)), error => error instanceof StorageError && error.code === 'STORAGE_NATIVE_STARTUP' && error.cause === native && error.message.includes('synthetic_stopped'));
});
