import {object as requireJsonObject} from "../../../serde-value.mts";
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original concept_capture_waits.rs fixture, spawn, rows and two cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setImmediate as yieldNow} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {NewConceptDetails} from '@research-assistant/workbench-backend-sdk/concepts';
import type {ConceptCaptureDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/capture';
import type {KnowledgeValidationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde, type WorkflowDecisionV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiError, AiCommandError} from '../../../../../src/ai/error.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './matrix-fixture.mts';
import {knowledge, installKnowledgeSql} from './wait-policy-fixtures.mts';
import {SQL} from './non-actual-capture-definition-resources.mts';
async function fixture(t: TestContext, wrongFamily: boolean): Promise<readonly [Fixture, ConceptCaptureDraft]> {
  const f = await Fixture.create(t); await seed(f); const concept: NewConceptDetails = {label: 'Captured concept', explanation: 'Source definition', disambiguation: '', domain: '', tradition: '', period: '', changeReason: null}, draft: ConceptCaptureDraft = {termText: 'Captured term', language: null, anchorId: 'matrix-first-anchor', usageText: '', resolution: {kind: 'create_new', concept: structuredClone(concept), definitionStatement: null}}, inputs: Input[] = [{kind: 'capture', draft: structuredClone(draft), quote: 'Synthetic first result'}, {kind: 'term', text: draft.termText, language: ''}, {kind: 'details', details: concept}, {kind: 'nameCollision', collision: false}], outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of inputs.entries()) {const decision: WorkflowDecisionV1 = wrongFamily && ordinal === 2 ? {kind: 'selectionEvidence', result: {Ok: []}} : {kind: 'knowledgeValidation', decision: await knowledge('concept_capture_waits', input)}, wire = {kind: 'knowledgeValidation' as const, ordinal: BigInt(ordinal), input}; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, 2, false); await f.bind(); return [f, draft];
}
function spawn(f: Fixture, draft: ConceptCaptureDraft) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.captureConcept(store, key, draft));}
function rows(f: Fixture): Promise<bigint> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['concept_capture_waits.rs'][0]!); try {return (await readArrayRows(statement, []))[0]![0] as bigint;} finally {await statement.finalize();}});}
test('human_capture_wait_rolls_back_prefix_and_rejects_changed_anchor_or_wrong_family', async t => {
  for (const wrong of [false, true]) {const [f, draft] = await fixture(t, wrong), call = spawn(f, draft), entered = await f.entered(2); if (!entered) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`capture gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); if (!wrong) await withDb(f.store, db => db.run(SQL['concept_capture_waits.rs'][1]!)); await f.release(); let error; try {await call.promise; assert.fail('expected original capture failure');} catch (cause) {error = cause as AiError;} const value = AiCommandError.from(error).toJSON(); assert.equal(requireJsonObject(value.nativeFailure).code, wrong ? 'plugin_host_response_mismatch' : 'plugin_host_source_changed'); assert.ok(typeof requireJsonObject(value.nativeFailure).requestId === 'string'); assert.equal(await rows(f), 0n); await f.service.shutdown();}
});
test('human_capture_aborted_caller_retains_owned_completion_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const [f, draft] = await fixture(t, false), call = spawn(f, draft); if (!await f.entered(2)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`capture gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); call.abort(); try {await call.promise;} catch {} if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.equal(await rows(f), 0n);} else {await f.release(); await timeout((async () => {while (await rows(f) <= 0n) await yieldNow();})(), WAIT); await f.service.shutdown(); assert.equal(await rows(f), 6n);}}
});
