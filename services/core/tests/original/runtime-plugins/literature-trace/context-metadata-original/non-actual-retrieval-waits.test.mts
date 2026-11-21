import {record as requireFixtureRecord} from "../../../serde-value.mts";
/** Full original retrieval_waits.rs output/configure helpers and actual wait/recheck case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {ConceptRetrievalInputV1Serde, ConceptRetrievalDecisionV1Serde, type ConceptRetrievalInputV1 as Input, type ConceptRetrievalDecisionV1 as Decision, type ConceptRetrievalPreviewDraft} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {EmbeddingAccess, JsonCredentialStore} from '../../../../../src/ai/index.mts';
import * as commands from '../../../../../src/runtime-plugins/literature-retrieval/commands.mts';
import {ConceptRetrievalManager} from '../../../../../src/runtime-plugins/literature-retrieval/manager.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {Fixture, timeout, WAIT, tasks} from './fixture.mts';
import {withDb} from './data.mts';
import {SQL} from './non-actual-foundations-resources.mts';
function output(input: Input, decision: Decision): CatalogOutput {return {kind: 'conceptRetrieval', outcome: {input: {cborBase64: encodePayload(input, ConceptRetrievalInputV1Serde)}, decisionCborBase64: encodePayload(decision, ConceptRetrievalDecisionV1Serde)}};}
async function configure(f: Fixture, draft: ConceptRetrievalPreviewDraft, exists: boolean): Promise<void> {const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.concept-retrieval', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); for (const name of await fs.readdir(resourceDirectory())) if (name.startsWith('concept-retrieval-')) await fs.copyFile(path.join(resourceDirectory(), name), path.join(directory, 'data', name)); await f.configure([output({stage: 'validateDraft', draft: structuredClone(draft)}, {stage: 'query', query: draft.query, fts_query: 'Read', query_sha256: 'a'.repeat(64)}), output({stage: 'validatePaper', exists}, exists ? {stage: 'paperValidated'} : {stage: 'rejected', message: '当前论文不存在'})], 1, false);}
test('native_paper_wait_releases_database_guard_and_rechecks_absent_row_before_rejection', async t => {
  const f = await Fixture.create(t), draft: ConceptRetrievalPreviewDraft = {clientRequestId: 'wait-preview', paperId: 'appeared', query: 'Read'}; await configure(f, draft, false); const access = new EmbeddingAccess(JsonCredentialStore.fromPath(path.join(f._data.path, 'empty-credentials.json'))), work = tasks.spawn(() => commands.previewSelected(f.store.clone(), access, new ConceptRetrievalManager(), draft)), entered = await f.entered(1), store = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['retrieval_waits.rs'][0]!);})), writerFinished = timeout(writer.promise, WAIT); await f.release(); assert.ok(entered); await writerFinished; let error; try {await timeout(work.promise, WAIT); assert.fail('paper source changed');} catch (cause) {error = cause;} assert.equal(requireFixtureRecord(error).code, 'storage_error'); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(error).nativeFailure).dataError).code, 'plugin_data_snapshot_changed'); assert.equal(Object.hasOwn(requireFixtureRecord(error), 'providerError'), false); assert.equal(Object.hasOwn(requireFixtureRecord(requireFixtureRecord(error).nativeFailure), 'nativeRequestId'), false); assert.equal(await f.calls(), 2); await f.service.shutdown();
});
