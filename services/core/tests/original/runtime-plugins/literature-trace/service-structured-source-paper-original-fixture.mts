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
import * as preparation from '../../../../src/ai/paper-context/prepare.mts';
import * as previews from '../../../../src/ai/paper-context/preview.mts';
import {insertIn} from '../../../../src/agent/repository/submissions.mts';
import {submissionContextFromPreview} from '../../../../src/ai/paper-context/agent-preview.mts';
import {Fixture, context, policy, PaperContextResources, outcome, encodePayload, randomUUID, scalar, rows, SQL, tasks, type JsonValue} from './service-structured-source-original-fixture.mts';
export {preparation, previews};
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
export function traceState(f: Fixture): Promise<unknown> {return f.db(db => scalar(db, SQL['tests/paper_retrieval.rs'][1]!));}
