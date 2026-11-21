import {string as fixtureString} from './actual-matrix-fixture.mts';
import {sqlInteger} from '../../../sqlite-values.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original shared_foundations_waits.rs Recorded/fixture/rows/spawn/draft and two cases. */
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
import * as foundations from '../../../../../src/runtime-plugins/literature-knowledge-promotion/foundations.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './evolution-fixture.mts';
import {knowledge, installKnowledgeSql, KNOWLEDGE_SQL} from './wait-policy-fixtures.mts';
import {knowledgeSqlForTest} from './knowledge-sql-test-source.mts';
import {SQL} from './non-actual-knowledge-waits-resources.mts';
class Recorded {readonly inputs = new Map<bigint, Input>(); decide(ordinal: bigint, input: Input) {const decision = knowledge('shared_foundations_waits', input), previous = this.inputs.get(ordinal); this.inputs.set(ordinal, structuredClone(input)); if (previous !== undefined) assert.deepEqual(previous, input); return decision;} registerSemantic(): never {throw new Error('Original evolution never registers semantic representations');}}
async function fixture(t: TestContext): Promise<Fixture> {
  const f = await Fixture.create(t); await seed(f); const sql = knowledgeSqlForTest(KNOWLEDGE_SQL), policy = new Recorded(); await withDb(f.store, async db => {await db.exec('BEGIN'); await foundations.prepareStart(db, sql, policy, draft()); await foundations.prepareResults(db, sql, policy, draft()); await db.exec('ROLLBACK');}); const outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of [...policy.inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {const decision = {kind: 'knowledgeValidation' as const, decision: knowledge('shared_foundations_waits', input)}, wire = {kind: 'knowledgeValidation' as const, ordinal, input}; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, 1, false); await f.bind(); return f;
}
function rows(f: Fixture): Promise<readonly [bigint, bigint, string]> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['shared_foundations_waits.rs'][0]!); try {const row=(await readArrayRows(statement, []))[0];assert.ok(row);return [sqlInteger(row[0]),sqlInteger(row[1]),fixtureString(row[2])] as const;} finally {await statement.finalize();}});}
function spawn(f: Fixture) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.sharedFoundations(store, key, draft()));}
test('shared_foundations_wait_releases_guard_and_preserves_failed_run_on_source_change', async t => {
  const f = await fixture(t), call = spawn(f); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`Evolution gate not reached: ${String(result)}`);} assert.deepEqual(await rows(f), [1n, 0n, 'running']); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['shared_foundations_waits.rs'][1]!);}); await f.release(); let error; try {await call.promise; assert.fail('expected source change');} catch (cause) {error = cause as import('../../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;} assert.equal(error.code, 'plugin_host_source_changed'); assert.ok(error.requestId !== null); assert.ok(error.conceptAlgorithm!.objectId !== null); assert.deepEqual(await rows(f), [1n, 0n, 'failed']); await f.service.shutdown();
});
test('shared_foundations_caller_abort_keeps_owned_completion_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const f = await fixture(t), call = spawn(f); if (!await f.entered(1)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`Evolution gate not reached: ${String(result)}`);} call.abort(); if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.deepEqual(await rows(f), [1n, 0n, 'failed']);} else {await f.release(); const deadline = performance.now() + 10000; for (;;) {if ((await rows(f))[2] === 'succeeded') break; assert.ok(performance.now() < deadline, 'Owned evolution did not settle'); await delay(10);} assert.deepEqual(await rows(f), [1n, 3n, 'succeeded']); await f.service.shutdown();}}
});

function draft() {return {paperIds: ['paper-1', 'paper-2', 'paper-3']};}
