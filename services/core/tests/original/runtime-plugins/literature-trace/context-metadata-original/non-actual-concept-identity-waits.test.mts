import {sqlInteger} from '../../../sqlite-values.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original concept_identity_waits.rs Recorded/fixture/rows/spawn and three cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setImmediate as yieldNow} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {IdentityRequestV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/identity';
import type {KnowledgeValidationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {KnowledgeIo} from '../../../../../src/runtime-plugins/literature-knowledge-promotion/index.mts';
import * as identity from '../../../../../src/runtime-plugins/literature-knowledge-promotion/identity.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './matrix-fixture.mts';
import {knowledge, installKnowledgeSql, KNOWLEDGE_SQL} from './wait-policy-fixtures.mts';
import {knowledgeSqlForTest} from './knowledge-sql-test-source.mts';
import {SQL} from './non-actual-knowledge-waits-resources.mts';
class Recorded {readonly inputs = new Map<bigint, Input>(); decide(ordinal: bigint, input: Input) {const result = knowledge('concept_identity_waits', input), previous = this.inputs.get(ordinal); this.inputs.set(ordinal, structuredClone(input)); if (previous !== undefined) assert.deepEqual(previous, input); return result;} async registerSemantic(): Promise<void> { /* Original fixture intentionally returns Ok(()). */ }}
async function fixture(t: TestContext, split: boolean): Promise<readonly [Fixture, IdentityRequestV1, number]> {
  const f = await Fixture.create(t); await seed(f); await withDb(f.store, db => db.exec(SQL['concept_identity_waits.rs'][0]!)); let request: IdentityRequestV1;
  if (split) {const summary = (id: string, label: string) => ({id, label, revision: 1n, termCount: 1n, definitionCount: 0n, sourceCount: 0n}), snapshot = {survivor: summary('identity-survivor', 'Survivor'), sources: [summary('identity-source', 'Source')], affectedRelationIds: []}; await withDb(f.store, async db => {await db.run(SQL['concept_identity_waits.rs'][1]!, [Buffer.from(encodeJsonValue(snapshot)).toString()]); await db.run(SQL['concept_identity_waits.rs'][2]!);}); request = {kind: 'split', draft: {mergeEventId: 'identity-merge', sourceConceptIds: ['identity-source'], rationale: 'Split'}};}
  else request = {kind: 'merge', draft: {survivorId: 'identity-survivor', survivorExpectedRevision: 1n, sources: [{id: 'identity-source', expectedRevision: 1n}], rationale: 'Merge'}};
  const sql = knowledgeSqlForTest(KNOWLEDGE_SQL), policy = new Recorded(); await withDb(f.store, async db => {await identity.precheck(policy, request); await db.exec('BEGIN'); await new KnowledgeIo(db, sql, policy).writeIdentity(request); await db.exec('ROLLBACK');}); const gate = split ? 3 : 6; assert.equal(policy.inputs.has(BigInt(gate)), true); const outputs: CatalogOutput[] = [];
  for (const [ordinal, input] of [...policy.inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {const decision = {kind: 'knowledgeValidation' as const, decision: knowledge('concept_identity_waits', input)}, wire = {kind: 'knowledgeValidation' as const, ordinal, input}; outputs.push({kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(wire, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}});}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); for (const id of ['literature.analysis-workflow', 'literature.concepts']) array(manifest.provides).push({id, version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); await installKnowledgeSql(directory); await f.configure(outputs, gate, false); await f.bind(); return [f, request, gate];
}
function rows(f: Fixture): Promise<readonly [bigint, bigint, bigint]> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['concept_identity_waits.rs'][3]!); try {const row=(await readArrayRows(statement, []))[0];assert.ok(row);return [sqlInteger(row[0]),sqlInteger(row[1]),sqlInteger(row[2])] as const;} finally {await statement.finalize();}});}
function spawn(f: Fixture, request: IdentityRequestV1) {const service = f.service, store = f.store.clone(), key = f.key; return tasks.spawn(() => service.conceptIdentity(store, key, request));}
test('concept_identity_merge_wait_releases_guard_and_rejects_changed_summary', async t => {
  const [f, request, gate] = await fixture(t, false), call = spawn(f, request); if (!await f.entered(gate)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`merge gate not reached: ${String(result)}`);} assert.deepEqual(await rows(f), [0n, 0n, 0n]); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['concept_identity_waits.rs'][4]!);}); await f.release(); let error; try {await call.promise; assert.fail('expected changed summary');} catch (cause) {error = cause as import('../../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;} assert.equal(error.code, 'plugin_host_source_changed'); assert.ok(error.requestId !== null); assert.deepEqual(await rows(f), [0n, 0n, 0n]); await f.service.shutdown();
});
test('concept_identity_split_wait_rolls_back_prefix_and_rejects_changed_mapping', async t => {
  const [f, request, gate] = await fixture(t, true), call = spawn(f, request); if (!await f.entered(gate)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`split gate not reached: ${String(result)}`);} assert.deepEqual(await rows(f), [1n, 1n, 0n]); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); const competing: IdentityRequestV1 = {kind: 'split', draft: {mergeEventId: 'identity-merge', sourceConceptIds: ['identity-source'], rationale: 'Competing split'}}, sql = knowledgeSqlForTest(KNOWLEDGE_SQL), concurrent = new Recorded(); await identity.precheck(concurrent, competing); await db.exec('BEGIN'); await new KnowledgeIo(db, sql, concurrent).writeIdentity(competing); await db.exec('COMMIT');}); const external = await rows(f); assert.deepEqual(external, [2n, 0n, 2n]); await f.release(); let error; try {await call.promise; assert.fail('expected changed mapping');} catch (cause) {error = cause as import('../../../../../src/runtime-plugins/native/diagnostics.mts').NativeHostError;} assert.equal(error.code, 'plugin_host_source_changed'); assert.deepEqual(await rows(f), external); await f.service.shutdown();
});
test('concept_identity_aborted_caller_keeps_owner_and_shutdown_drains', async t => {
  for (const shutdown of [false, true]) {const [f, request, gate] = await fixture(t, false), call = spawn(f, request); if (!await f.entered(gate)) {await f.release(); const result = await call.promise.then(Ok => ({Ok}), Err => ({Err})); assert.fail(`identity gate not reached: ${String(result)}`);} assert.deepEqual(await rows(f), [0n, 0n, 0n]); call.abort(); try {await call.promise;} catch {} if (shutdown) {const stopping = f.service.shutdown(); assert.equal(await tasks.pollPending(stopping), true); await f.release(); await stopping; assert.deepEqual(await rows(f), [0n, 0n, 0n]);} else {await f.release(); await timeout((async () => {while ((await rows(f))[0] === 0n) await yieldNow();})(), WAIT); await f.service.shutdown(); assert.deepEqual(await rows(f), [1n, 1n, 1n]);}}
});
