import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original manual_relation_waits.rs Recorded/fixture/rows/spawn and two cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setImmediate as yieldNow} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {KnowledgeValidationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {RelationAssertionDraftSerde, type RelationAssertionDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as relation from '../../../../../src/runtime-plugins/literature-knowledge-promotion/relation.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './matrix-fixture.mts';
import {knowledge, installKnowledgeSql, KNOWLEDGE_SQL} from './wait-policy-fixtures.mts';
import {knowledgeSqlForTest} from './knowledge-sql-test-source.mts';
import {SQL} from './non-actual-knowledge-waits-resources.mts';
class Recorded {readonly inputs: Input[] = []; decide(_ordinal: bigint, input: Input) {const decision = knowledge('manual_relation_waits', input); this.inputs.push(input); return decision;} registerSemantic(): never {throw new Error('relations do not register semantic objects');}}
async function fixture(t: TestContext): Promise<readonly [Fixture, RelationAssertionDraft]> {
  const f = await Fixture.create(t); await seed(f); await withDb(f.store, db => db.exec(SQL['manual_relation_waits.rs'][0]!)); const draft = RelationAssertionDraftSerde.decode(encodeJsonValue({subject: {kind: 'paper', id: 'paper'}, predicateKind: 'related_to', object: {kind: 'note_page', id: 'relation-note'}, scopeNote: ' Scope '})), policy = new Recorded(), sql = knowledgeSqlForTest(KNOWLEDGE_SQL); await withDb(f.store, db => relation.prepareRelation(db, sql, policy, draft)); const outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of policy.inputs.entries()) {const decision = {kind: 'knowledgeValidation' as const, decision: knowledge('manual_relation_waits', input)} as const, wire = {kind: 'knowledgeValidation' as const, ordinal: BigInt(ordinal), input} as const; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, 3, false); await f.bind(); return [f, draft];
}
function rows(f: Fixture): Promise<bigint> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['manual_relation_waits.rs'][1]!); try {return (await readArrayRows(statement, []))[0]![0] as bigint;} finally {await statement.finalize();}});}
function spawn(f: Fixture, draft: RelationAssertionDraft) {const owner = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => owner.saveRelation(store, key, draft));}
test('manual_relation_wait_releases_guard_before_begin_and_rejects_changed_node', async t => {
  const [f, draft] = await fixture(t), call = spawn(f, draft); if (!await f.entered(3)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`relation gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['manual_relation_waits.rs'][2]!);}); await f.release(); let error; try {await call.promise; assert.fail('expected changed node');} catch (cause) {error = cause as import('../../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;} assert.equal(error.code, 'plugin_host_source_changed'); assert.ok(error.requestId !== null); assert.equal(await rows(f), 0n); await f.service.shutdown();
});
test('manual_relation_aborted_caller_keeps_owner_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const [f, draft] = await fixture(t), call = spawn(f, draft); if (!await f.entered(3)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`relation gate not reached: ${String(result)}`);} assert.equal(await rows(f), 0n); await withDb(f.store, async db => {assert.equal(db.inTransaction, false);}); call.abort(); try {await call.promise;} catch {} if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.equal(await rows(f), 0n);} else {await f.release(); await timeout((async () => {while (await rows(f) === 0n) await yieldNow();})(), WAIT); await f.service.shutdown(); assert.equal(await rows(f), 1n);}}
});
