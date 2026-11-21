import {string as fixtureString} from './actual-matrix-fixture.mts';
import {sqlInteger} from '../../../sqlite-values.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original concept_evolution_waits.rs Recorded/fixture/rows/spawn and three cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {KnowledgeValidationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as evolution from '../../../../../src/runtime-plugins/literature-knowledge-promotion/evolution.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture} from './fixture.mts';
import {withDb} from './data.mts';
import {seed, insertAssertion} from './evolution-fixture.mts';
import {knowledge, installKnowledgeSql, KNOWLEDGE_SQL} from './wait-policy-fixtures.mts';
import {knowledgeSqlForTest} from './knowledge-sql-test-source.mts';
import {SQL} from './non-actual-knowledge-waits-resources.mts';
class Recorded {readonly inputs = new Map<bigint, Input>(); decide(ordinal: bigint, input: Input) {const decision = knowledge('concept_evolution_waits', input), previous = this.inputs.get(ordinal); this.inputs.set(ordinal, structuredClone(input)); if (previous !== undefined) assert.deepEqual(previous, input); return decision;} registerSemantic(): never {throw new Error('Original evolution never registers semantic representations');}}
// Original evolution.rs cfg(test)::start delegates to both production owners.
async function start(...args: Parameters<typeof evolution.prepareStart>) {const prepared = await evolution.prepareStart(...args); await evolution.insertStart(args[0], args[1], prepared); return prepared.snapshot;}
async function fixture(t: TestContext): Promise<Fixture> {
  const f = await Fixture.create(t); await seed(f); const sql = knowledgeSqlForTest(KNOWLEDGE_SQL), policy = new Recorded(); await withDb(f.store, async db => {await db.exec('BEGIN'); await start(db, sql, policy, 'concept-shared'); await evolution.prepareEvents(db, sql, policy, 'concept-shared'); await db.exec('ROLLBACK');}); const outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of [...policy.inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {const decision = {kind: 'knowledgeValidation' as const, decision: knowledge('concept_evolution_waits', input)}, wire = {kind: 'knowledgeValidation' as const, ordinal, input}; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, 1, false); await f.bind(); return f;
}
function rows(f: Fixture): Promise<readonly [bigint, bigint, string]> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['concept_evolution_waits.rs'][0]!); try {const row=(await readArrayRows(statement, []))[0];assert.ok(row);return [sqlInteger(row[0]),sqlInteger(row[1]),fixtureString(row[2])] as const;} finally {await statement.finalize();}});}
function spawn(f: Fixture) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.conceptEvolution(store, key, 'concept-shared'));}
test('concept_evolution_wait_releases_guard_and_preserves_failed_run_on_source_change', async t => {
  const f = await fixture(t), call = spawn(f); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`Evolution gate not reached: ${String(result)}`);} assert.deepEqual(await rows(f), [1n, 0n, 'running']); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['concept_evolution_waits.rs'][1]!);}); await f.release(); let error; try {await call.promise; assert.fail('expected source change');} catch (cause) {error = cause as import('../../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;} assert.equal(error.code, 'plugin_host_source_changed'); assert.ok(error.requestId !== null); assert.ok(error.conceptAlgorithm!.objectId !== null); assert.deepEqual(await rows(f), [1n, 0n, 'failed']); await f.service.shutdown();
});
test('concept_evolution_caller_abort_keeps_owned_completion_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const f = await fixture(t), call = spawn(f); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`Evolution gate not reached: ${String(result)}`);} call.abort(); if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.deepEqual(await rows(f), [1n, 0n, 'failed']);} else {await f.release(); const deadline = performance.now() + 10000; for (;;) {if ((await rows(f))[2] === 'succeeded') break; assert.ok(performance.now() < deadline, 'Owned evolution did not settle'); await delay(10);} assert.deepEqual(await rows(f), [1n, 2n, 'succeeded']); await f.service.shutdown();}}
});
test('concept_evolution_reuses_equal_classification_observations_without_limiting_result_rows', async t => {
  const f = await Fixture.create(t); await seed(f); const sql = knowledgeSqlForTest(KNOWLEDGE_SQL); await withDb(f.store, async db => {await db.exec(SQL['concept_evolution_waits.rs'][2]!); for (let index = 0; index < 130; index++) await insertAssertion(db, `transport-${String(index).padStart(3, '0')}`, 'paper-1', 'concept-shared', 'focal', 'unclear', 'Original repeated classification'); await db.exec(SQL['concept_evolution_waits.rs'][3]!); await db.exec('BEGIN'); const policy = new Recorded(); await start(db, sql, policy, 'concept-shared'); const events = await evolution.prepareEvents(db, sql, policy, 'concept-shared'); assert.equal(events.length, 132); assert.equal(policy.inputs.size, 2); const input = policy.inputs.get(1n)!; assert.equal(input.kind, 'evolutionEvents', 'classification observation'); assert.equal(input.noveltyStatuses.length, 3); assert.equal(events.filter(event => event.eventKind === 'unclear').length, 130); await db.exec('ROLLBACK');});
});
