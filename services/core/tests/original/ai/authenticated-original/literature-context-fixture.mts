import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Complete original Core literature_context/test_fixture.rs, single test owner. */
import assert from 'node:assert/strict';
import {readFile, writeFile, copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {TestContext} from 'node:test';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogInputSerde, CatalogOutputSerde, type CatalogInput, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import * as context from '@research-assistant/workbench-backend-sdk/paper-context';
import * as previewWire from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import type {PaperRetrievalInputV1} from '@research-assistant/workbench-backend-sdk/paper-retrieval';
import {encodePayload, decodePayload, type PaperContextInputV1} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../../../src/runtime-plugins/index.mts';
import {PaperContextResources} from '../../../../src/runtime-plugins/literature-context.mts';
import {PreviewResources} from '../../../../src/runtime-plugins/literature-context/preview.mts';
import type {PaperContextRequest, PaperAiReadingPrepareResult} from '../../../../src/ai/paper-reading-contracts.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {literatureFixture, catalogOracle} from '../../runtime-plugins/native/package-original-fixture.mts';
import {object} from '../provider-original/fixture.mts';
export async function expectedPreview(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, db: Connection, request: PaperContextRequest) {
  const resources = await PreviewResources.load(catalog, package_);
  for (const capture of [await resources.header(db, request), await resources.preflight(db, request)]) {
    const decision = await previewFor(catalog, package_, capture.input); assert.ok('validated' in decision);
  }
  const decision = await previewFor(catalog, package_, (await resources.snapshot(db, request)).input); assert.ok('previewed' in decision);
  assert.ok('previewed' in decision, 'unexpected preview decision'); return decision.previewed.preview;
}
export async function seedSnapshot(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, db: Connection, paper: string, prepared: PaperAiReadingPrepareResult, imageHashes: ReadonlyMap<string, string>) {
  const resources = await PaperContextResources.load(catalog, package_), input = {paperId: paper, attachmentStatuses: structuredClone(prepared.attachmentStatuses), contextItems: structuredClone(prepared.contextItems), imageHashes:Object.fromEntries(imageHashes)};
  const decision = await contextReply(catalog, package_, {operation: 'project', cborBase64: encodePayload(input, context.SnapshotProjectionInputV1Serde)});
  assert.ok(decision.status === 'projected', 'snapshot projection response'); const projection = decodePayload(decision.projectionCborBase64, context.SnapshotProjectionV1Serde), captured = await resources.captureSnapshot(db, projection);
  return resources.applySnapshot(db, paper, projection, captured, captured.existing?.contextHash ?? null);
}
export async function controlledPackage(t: TestContext) {
  const {root, catalog} = await literatureFixture(t, Buffer.from('#!/bin/sh\nexit 42\n')), packagePath = join(root.path, 'writing'), manifest = join(packagePath, 'manifest.json');
  const value = object(decodeJsonValue(await readFile(manifest))), provides = value.provides; assert.ok(Array.isArray(provides));
  provides.push({id: 'literature.paper-context', version: 1n}, {id: 'literature.paper-context-preview', version: 1n}, {id: 'literature.paper-context-prepare', version: 1n}, {id: 'literature.reading-evidence', version: 1n});
  await writeFile(manifest, encodeJsonValue(value)); const source = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');
  for (const name of ['attachments-paper-exists', 'attachments-all', 'attachments-exact', 'snapshot-load-header', 'snapshot-load-attachments', 'snapshot-load-items', 'snapshot-persist-find-hash', 'snapshot-membership', 'snapshot-item-geometry', 'snapshot-repair-delete-items', 'snapshot-repair-delete-attachments', 'snapshot-repair-delete-header', 'snapshot-persist-insert-header', 'snapshot-persist-insert-attachment', 'snapshot-persist-insert-item', 'preview-header', 'preview-items-budget', 'preview-attachments-budget', 'session-latest', 'session-summary']) {
    const file = `paper-context-${name}.v1.sql`; await copyFile(join(source, file), join(packagePath, 'data', file));
  }
  for (const name of ['snapshot-hash', 'snapshot-rows']) {const file = `reading-evidence-${name}.v1.sql`; await copyFile(join(source, file), join(packagePath, 'data', file));}
  const package_ = (await catalog.discover()).packages[0]; assert.ok(package_); await PaperContextResources.load(catalog, package_); await PreviewResources.load(catalog, package_); return {root, catalog, package: package_};
}
export async function policyCatalog(input: CatalogInput): Promise<CatalogOutput> {
  const path = new URL('../../../../../../tests/fixtures/paper-context-policy-v1/cases.json', import.meta.url), cases = decodeJsonValue(await readFile(path)); assert.ok(Array.isArray(cases));
  for (const row of cases) {assert.ok(Array.isArray(row) && row.length === 2); const expected = readShape(CatalogInputSerde.shape, row[0]);
    if (isDeepStrictEqual(expected, input)) {assert.ok(row[1]!==undefined);return CatalogOutputSerde.decode(encodeJsonValue(row[1]));}}
  return assert.fail('missing fixed Core context policy response');
}
async function contextReply(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, input: PaperContextInputV1) {
  const request: CatalogInput = {kind: 'preparePaperContext', input}, native = object(object(package_.manifest).native), entry = native.entry; assert.equal(typeof entry, 'string');assert.ok(typeof entry==='string');
  const executable = await catalog.resource(package_.packageKey, entry), output = Buffer.from(executable.bytes).subarray(0, 2).equals(Buffer.from('#!')) ? await policyCatalog(request) : await catalogOracle(catalog, package_.packageKey, request);
  assert.ok(output.kind === 'paperContext', 'context response'); return output.outcome.decision;
}
export async function build(input: context.PaperContextBuildInputV1) {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'build', cborBase64: encodePayload(input, context.PaperContextBuildInputV1Serde)}});
  assert.ok(output.kind === 'paperContext', 'context response'); assert.ok(output.outcome.decision.status === 'built', 'built response'); return decodePayload(output.outcome.decision.preparedCborBase64, context.PreparedPaperContextV1Serde);
}
export async function project(input: context.SnapshotProjectionInputV1) {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'project', cborBase64: encodePayload(input, context.SnapshotProjectionInputV1Serde)}}); assert.ok(output.kind === 'paperContext', 'context response');
  const decision = output.outcome.decision; if (decision.status === 'rejected') throw decision.message; assert.ok(decision.status === 'projected', 'projected response'); return decodePayload(decision.projectionCborBase64, context.SnapshotProjectionV1Serde);
}
export async function digest(input: context.SnapshotDigestInputV1): Promise<string> {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'digest', cborBase64: encodePayload(input, context.SnapshotDigestInputV1Serde)}}); assert.ok(output.kind === 'paperContext', 'context response');
  const decision = output.outcome.decision; if (decision.status === 'rejected') throw decision.message; assert.ok(decision.status === 'digested', 'digest response'); return decision.contextHash;
}
export async function preview(input: previewWire.PaperContextPreviewInputV1) {
  const output = await policyCatalog({kind: 'preparePaperContext', input: {operation: 'preview', cborBase64: encodePayload(input, previewWire.PaperContextPreviewInputV1Serde)}}); assert.ok(output.kind === 'paperContext', 'context response');
  assert.ok(output.outcome.decision.status === 'previewed', 'preview response'); return decodePayload(output.outcome.decision.decisionCborBase64, previewWire.PaperContextPreviewDecisionV1Serde);
}
export async function retrieval(input: PaperRetrievalInputV1) {
  const output = await policyCatalog({kind: 'decidePaperRetrievalTrace', input}); assert.ok(output.kind === 'paperRetrievalTrace', 'retrieval response'); return output.outcome;
}
async function previewFor(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, input: previewWire.PaperContextPreviewInputV1) {
  const decision = await contextReply(catalog, package_, {operation: 'preview', cborBase64: encodePayload(input, previewWire.PaperContextPreviewInputV1Serde)});
  assert.ok(decision.status === 'previewed', 'preview response'); return decodePayload(decision.decisionCborBase64, previewWire.PaperContextPreviewDecisionV1Serde);
}
