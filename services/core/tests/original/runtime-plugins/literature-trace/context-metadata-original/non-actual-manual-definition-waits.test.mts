import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original manual_definition_waits.rs fixture/spawn/rows and three cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {setImmediate as yieldNow} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {DefinitionClaimDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/manual';
import {KnowledgeValidationInputV1Serde, type KnowledgeValidationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {MAX_FRAME_BYTES} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './matrix-fixture.mts';
import {knowledge, installKnowledgeSql} from './wait-policy-fixtures.mts';
import {SQL} from './non-actual-capture-definition-resources.mts';
async function fixture(t: TestContext): Promise<readonly [Fixture, DefinitionClaimDraft]> {
  const f = await Fixture.create(t); await seed(f); await withDb(f.store, db => db.exec(SQL['manual_definition_waits.rs'][0]!)); const draft: DefinitionClaimDraft = {id: null, conceptId: 'definition-concept', statement: ' Definition Ω ', scopeNote: ' Scope ', anchorId: 'matrix-first-anchor', expectedRevision: null, changeReason: null}, inputs: Input[] = [{kind: 'definitionRevision', expectedRevision: null, currentRevision: null}, KnowledgeValidationInputV1Serde.decode(encodeJsonValue({kind: 'manualDefinition', conceptIdentitySha256: [...createHash('sha256').update(draft.conceptId).digest()], statementIsEmpty: draft.statement.trim() === ''}))], outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of inputs.entries()) {const decision = {kind: 'knowledgeValidation' as const, decision: knowledge('manual_definition_waits', input)} as const, wire = {kind: 'knowledgeValidation' as const, ordinal: BigInt(ordinal), input} as const; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, 1, false); await f.bind(); return [f, draft];
}
function rows(f: Fixture): Promise<bigint> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['manual_definition_waits.rs'][1]!); try {return (await readArrayRows(statement, []))[0]![0] as bigint;} finally {await statement.finalize();}});}
function spawn(f: Fixture, draft: DefinitionClaimDraft) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.saveDefinition(store, key, draft));}
test('manual_definition_wait_releases_guard_and_rejects_changed_canonical', async t => {
  const [f, draft] = await fixture(t), call = spawn(f, draft); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`definition gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); await withDb(f.store, db => db.exec(SQL['manual_definition_waits.rs'][2]!)); await f.release(); let error; try {await call.promise; assert.fail('expected changed canonical failure');} catch (cause) {error = cause as import('../../../../../src/ai/error.mts').AiError;} assert.equal(error.code(), 'plugin_host_source_changed'); assert.equal(await rows(f), 0n); await f.service.shutdown();
});
test('manual_definition_aborted_caller_keeps_owner_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const [f, draft] = await fixture(t), call = spawn(f, draft); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`definition gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); call.abort(); try {await call.promise;} catch {} if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.equal(await rows(f), 0n);} else {await f.release(); await timeout((async () => {while (await rows(f) === 0n) await yieldNow();})(), WAIT); await f.service.shutdown(); assert.equal(await rows(f), 1n);}}
});
test('manual_definition_text_exceeding_native_frame_uses_only_finite_observations', async t => {
  const [f, original] = await fixture(t), draft = {...original, statement: 'x'.repeat(MAX_FRAME_BYTES + 1)}, call = spawn(f, draft); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`large original draft did not reach its finite validation gate: ${String(result)}`);} assert.equal(await rows(f), 0n); call.abort(); try {await call.promise;} catch {} const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.equal(await rows(f), 0n);
});
