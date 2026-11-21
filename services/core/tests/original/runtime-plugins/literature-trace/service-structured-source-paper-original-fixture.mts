import {PrepareRequest} from '../../../../src/ai/paper-reading-contracts.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {RetrievalSelection} from '../../../../src/agent/retrieval-context.mts';
/** Original paper preparation/preview/submission/retrieval/turn helper bodies; same Core writers. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {PaperContextRequest} from '../../../../src/ai/paper-reading-contracts.mts';
import {PreviewResources} from '../../../../src/runtime-plugins/literature-context/preview.mts';
import * as previewWire from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import {PaperPreparationInputV1Serde} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {PaperPrepareIntent} from '../../../../src/data-interface/index.mts';
import * as preparation from '../../../../src/ai/paper-context/prepare.mts';
import * as previews from '../../../../src/ai/paper-context/preview.mts';
import * as readingSources from '../../../../src/agent/reading-sources.mts';
import {insertIn} from '../../../../src/agent/repository/submissions.mts';
import {submissionContextFromPreview} from '../../../../src/ai/paper-context/agent-preview.mts';
import {Fixture, context, policy, PaperContextResources, outcome, encodePayload, randomUUID, scalar, rows, SQL, tasks, type JsonValue} from './service-structured-source-original-fixture.mts';
export {preparation, previews, readingSources};
export const prepareRequest = () => new PrepareRequest('paper', ['selected'], []);
export async function catalogResponse(input: CatalogInput): Promise<CatalogOutput> {return policy.policyCatalog(input);}
export async function preparationOutputs(f: Fixture): Promise<CatalogOutput[]> {
  const package_ = (await f.service.catalog.discover()).packages[0], resources = await PaperContextResources.load(f.service.catalog, requireFixtureValue(package_)), capture = await f.db(db => resources.captureBuild(db, 'paper', ['selected'])), prepared = await policy.build(capture.input), projection: context.SnapshotProjectionInputV1 = {paperId: 'paper', attachmentStatuses: structuredClone(prepared.attachmentStatuses), contextItems: prepared.contextItems, imageHashes: {}};
  const inputs = [{operation: 'build', cborBase64: encodePayload(capture.input, context.PaperContextBuildInputV1Serde)}, {operation: 'prepare', cborBase64: encodePayload({snapshotReady: {attachmentStatuses: prepared.attachmentStatuses}}, PaperPreparationInputV1Serde)}, {operation: 'project', cborBase64: encodePayload(projection, context.SnapshotProjectionInputV1Serde)}] as const; return Promise.all(inputs.map(input => catalogResponse({kind: 'preparePaperContext', input})));
}
export function spawnPreparation(f: Fixture) {const store = f.store.clone(); return tasks.spawn(() => preparation.prepareContext(store, prepareRequest()));}
export async function preparePreview(f: Fixture): Promise<readonly [PaperContextRequest, CatalogOutput[]]> {
  const p = (await f.prepared()).projection, catalog = f.service.catalog, package_ = (await catalog.discover()).packages[0], resources = await PaperContextResources.load(catalog, requireFixtureValue(package_));
  return f.db(async db => {const captured = await resources.captureSnapshot(db, p); await resources.applySnapshot(db, 'paper', p, captured, null); const request: PaperContextRequest = {paperId: 'paper', snapshotId: p.snapshotId, expectedContextHash: p.contextHash}, preview = await PreviewResources.load(catalog, requireFixtureValue(package_)), captures = [await preview.header(db, request), await preview.preflight(db, request), await preview.snapshot(db, request)], outputs: CatalogOutput[] = [];
    for (const capture of captures) {const decision = await policy.preview(structuredClone(capture.input)); outputs.push(outcome({operation: 'preview', cborBase64: encodePayload(capture.input, previewWire.PaperContextPreviewInputV1Serde)}, {status: 'previewed', decisionCborBase64: encodePayload(decision, previewWire.PaperContextPreviewDecisionV1Serde)}));} return [request, outputs];
  });
}
export function spawnPreview(f: Fixture, request: PaperContextRequest) {const store = f.store.clone(); return tasks.spawn(() => previews.previewContext(store, request));}
export async function prepareSubmission(f: Fixture): Promise<readonly [PaperPrepareIntent, CatalogOutput[]]> {
  const [snapshot, outputs] = await preparePreview(f), conversation = randomUUID(); await f.db(async db => {await db.run(SQL['tests/paper_submission.rs'][0]!, [conversation]); await db.run(SQL['tests/paper_submission.rs'][1]!, [conversation]);});
  return [new PaperPrepareIntent({conversationId: conversation, requestId: randomUUID(), paperId: 'paper', paperContextSnapshotId: snapshot.snapshotId, expectedContextHash: snapshot.expectedContextHash, text: 'Read the frozen paper', userInput: [], retrieval: null, model: null, sessionConfig: null, turnConfig: null}, null), outputs];
}
export function model() {return [{providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null}, null, null] as const;}
export function submissionCounts(f: Fixture): Promise<readonly unknown[]> {return f.db(async db => {assert.equal(db.inTransaction, false, 'no transaction may cross a Native wait'); return (await rows(db, SQL['tests/paper_submission.rs'][2]!))[0]!;});}
export function spawnSubmission(f: Fixture, intent: PaperPrepareIntent) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.preparePaperSubmission(store, key, intent, model()));}
export async function withTrace(f: Fixture, expires: string): Promise<readonly [PaperPrepareIntent, CatalogOutput[]]> {
  const [intent, outputs] = await prepareSubmission(f), body = '[CN-S1] Synthetic paper evidence Ω', hash = (value: string) => createHash('sha256').update(value).digest('hex'); await f.db(db => db.run(SQL['tests/paper_retrieval.rs'][0]!, [hash(intent.request.text.trim()), body, hash(body), expires])); intent.request.retrieval = new RetrievalSelection('paper-trace', intent.request.text);
  const row = {paperId: 'paper', querySha256: hash(intent.request.text.trim()), status: 'previewed', contextText: body, contextSha256: hash(body), expired: expires.startsWith('2000')}, result = await policy.retrieval({paperId: 'paper', query: intent.request.text, row}); outputs.push({kind: 'paperRetrievalTrace', outcome: result}); return [intent, outputs];
}
export function traceState(f: Fixture): Promise<unknown> {return f.db(db => scalar(db, SQL['tests/paper_retrieval.rs'][1]!));}
export async function prepareTurnSources(f: Fixture): Promise<readonly [readingSources.Request, string, CatalogOutput[]]> {
  const [snapshot, outputs] = await preparePreview(f), package_ = (await f.service.catalog.discover()).packages[0];
  return f.db(async db => {const preview = await policy.expectedPreview(f.service.catalog, requireFixtureValue(package_), db, snapshot), input = {remoteCompactionV2: null, text: 'Original paper question', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'fixture', revision: null}, reasoningEffort: null, serviceTier: null, context: submissionContextFromPreview(preview), instructions: [], instructionConfigs: [], skills: []}, conversation = randomUUID(); await db.run(SQL['tests/paper_turn_sources.rs'][0]!, [conversation]); await db.run(SQL['tests/paper_turn_sources.rs'][1]!, [conversation]); await db.exec('BEGIN'); try {const record = await insertIn(db, conversation, randomUUID(), input); await db.run(SQL['tests/paper_turn_sources.rs'][2]!, [conversation, record.request_id, record.turn_id, snapshot.snapshotId, snapshot.expectedContextHash]); await db.exec('COMMIT'); return [{conversationId: conversation, paperId: 'paper', turnId: record.turn_id}, conversation, outputs];} catch (cause) {await db.exec('ROLLBACK'); throw cause;}});
}
export function spawnTurnSources(f: Fixture, request: readingSources.Request) {const store = f.store.clone(); return tasks.spawn(() => readingSources.read(store, request));}
