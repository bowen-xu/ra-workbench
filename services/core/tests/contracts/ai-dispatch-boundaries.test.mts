import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PaperContextPreview, PaperContextRequest} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {AppStore} from '../../src/storage/app-store.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {AgentModelResolver} from '../../src/agent/model.mts';
import {AiError} from '../../src/ai/error.mts';
import {AiRunManager} from '../../src/ai/run-manager.mts';
import {executeOverview} from '../../src/ai/overview-task.mts';
import {executeResearchTask} from '../../src/ai/research-task.mts';
import {executeSuggestions, start} from '../../src/ai/suggestion-task.mts';
import {previewContext} from '../../src/ai/paper-context/preview.mts';
import {prepareSources} from '../../src/ai/paper-generation.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {DoclingPreparation} from '../../src/docling/preparation.mts';
import type {DoclingParseRunDetail} from '../../src/docling/model.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {temporaryDirectory} from '../original/platform/service-original-fixture.mts';
import {runFixture} from '../original/ai/reading-original/overview-fixture.mts';
import {diagnosticDraft} from '../original/ai/runtime-original/fixture.mts';

async function fixture(t: TestContext) {
  const root = await temporaryDirectory(t), db = await sqlite3.open(':memory:');
  t.after(async () => {await db.close();});
  const store = await AppStore.forTest(db, join(root, 'objects'));
  const credentials = JsonCredentialStore.fromPath(join(root, 'synthetic-credentials.json'));
  const models = AgentModelResolver.fromAppStore(store, credentials);
  const app = new NodeApplicationHandle({identifier: 'synthetic.app', version: '0.0.0', isDebugBuild: true, usesDevelopmentData: true,
    paths: {data: root, configuration: root, cache: root, home: root, resources: root, development: root}, runtimeEvents: new RuntimeEvents(() => undefined)});
  return {root, store, credentials, models, app};
}

test('absent Native binding follows the original policy boundary for all dispatchers', async t => {
  const {store, app, credentials} = await fixture(t), sentinel = new AiError('CapabilityUnavailable', 'synthetic policy');
  assert.equal(store.nativeNoteTrace(), null);
  const policy = t.mock.method(store, 'requireGenerationPolicySource', () => {throw sentinel;});
  const signal = new CancellationSignal(), sequence = {load: () => 0n, fetchAdd: (_value: bigint) => 0n};
  const run = runFixture(null);
  for (const [execute, taskKind] of [[executeOverview, 'paper_profile_classification'], [executeResearchTask, 'reference_extraction'], [executeSuggestions, 'paper_suggestions']] as const) {
    await assert.rejects(execute(app, store, credentials, {...run, taskKind}, signal, sequence), cause => cause === sentinel);
  }
  assert.equal(policy.mock.callCount(), 3);
  await assert.rejects(start(app, store, credentials, new AiRunManager(), diagnosticDraft('synthetic')), cause => cause instanceof AiError && cause.code() === 'capability_unavailable');
});

test('paper preview unwraps Native success and preserves the exact wire refusal', async t => {
  const {store} = await fixture(t), service = new LiteratureTraceService(new RuntimePluginCatalog(null));
  const key = 'b'.repeat(64), bound = store.withNativeNoteTrace({service, packageKey: key});
  const request = {paperId: randomUUID(), snapshotId: 'paper-context-'+'c'.repeat(64), expectedContextHash: 'c'.repeat(64)};
  const value: PaperContextPreview = {paperId: request.paperId, snapshotId: request.snapshotId, schemaVersion: 1, contextHash: request.expectedContextHash, attachments: [], items: []};
  const refusal = {code: 'synthetic_refusal', message: 'synthetic refusal', requestId: randomUUID()};
  let result: SerdeResult<PaperContextPreview, JsonValue> = {Ok: value};
  t.mock.method(service, 'previewPaperContext', async (_store: AppStore, selected: string, received: PaperContextRequest) => {assert.equal(selected, key); assert.equal(received, request); return result;});
  assert.equal(await previewContext(bound, request), value);
  result = {Err: refusal}; await assert.rejects(previewContext(bound, request), cause => cause === refusal);
});

test('source preparation consumes flattened parse statuses and stops at the first unusable source', async t => {
  const {store} = await fixture(t), paper = randomUUID();
  const preparation = DoclingPreparation.withParser({parse: async () => {throw new Error('unexpected parser call');}});
  t.mock.method(store, 'doclingPreparation', () => preparation);
  let detail: DoclingParseRunDetail = {id: randomUUID(), itemId: paper, attachmentId: randomUUID(), contentSha256: 'd'.repeat(64), serviceBaseUrl: 'synthetic', doclingStatus: 'success', parseStatus: 'success', errorMessage: null, processingTimeSeconds: null, createdAt: 'synthetic', finishedAt: 'synthetic', jsonContent: {}, rawResponse: {}};
  const ensure = t.mock.method(preparation, 'ensure', async (_store: AppStore, selectedPaper: string, attachment: string) => {assert.equal(selectedPaper, paper); return {...detail, attachmentId: attachment};});
  await prepareSources(store, paper, ['a', 'b']); assert.equal(ensure.mock.callCount(), 2);
  detail = {...detail, parseStatus: 'partial_success'}; await prepareSources(store, paper, ['c']);
  detail = {...detail, parseStatus: 'failed', errorMessage: 'synthetic conversion failure'};
  await assert.rejects(prepareSources(store, paper, ['d', 'not-read']), cause => cause instanceof AiError && cause.message.includes('synthetic conversion failure'));
  assert.equal(ensure.mock.callCount(), 4);
  detail = {...detail, parseStatus: 'success', jsonContent: null, errorMessage: null};
  await assert.rejects(prepareSources(store, paper, ['e']), AiError);
  await assert.rejects(prepareSources(store, paper, []), AiError);
  assert.equal(ensure.mock.callCount(), 5);
});
