import {sqlInteger} from '../../../sqlite-values.mts';
import {string as requireJsonString} from '../../../serde-value.mts';
import {object as requireJsonObject} from "../../../serde-value.mts";
import {originalSql} from "../../../sqlite-hooks.mts";
import {type MutableDto, copyDto} from '../../../serde-value.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Full original evidence_write_waits.rs Static/sql/draft/ready/setup/start/counts/finish and five cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parse as parseUuid} from 'uuid';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {ClaimDraftSerde, type ClaimDraft, type EvidenceWriteInputV1} from '@research-assistant/workbench-backend-sdk/evidence-write';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as claims from '../../../../../src/runtime-plugins/literature-claims/index.mts';
import type {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed} from './matrix-fixture.mts';
import {EVIDENCE_WRITE_SQL, EVIDENCE_READ_SQL} from './workflow-wait-fixtures.mts';
import {claimsSqlForTest, evidenceReadSqlForTest} from './fixed-sql-test-sources.mts';
import {SQL} from './non-actual-matrix-evidence-resources.mts';
class Static implements claims.ClaimsPolicy {validate(input: EvidenceWriteInputV1): void {if (input.kind === 'claim') {assert.ok(['Manual original Ω', 'Concurrent accepted edit'].includes(input.statement)); assert.equal(input.epistemicRole, 'assertion');} else assert.fail('fixture preparation saves only a claim');}}
function sql() {return claimsSqlForTest(EVIDENCE_WRITE_SQL, evidenceReadSqlForTest(EVIDENCE_READ_SQL));}
function draft(): MutableDto<ClaimDraft> {return copyDto<ClaimDraft>(ClaimDraftSerde.decode(encodeJsonValue({projectId: 'matrix-project', statement: ' Manual original Ω '})));}
function ready(): CatalogOutput {return {kind: 'evidenceWriteDecision', decision: {rejection: null}};}
async function setup(t: TestContext, update: boolean, outputs: readonly CatalogOutput[], gate: number | null): Promise<readonly [Fixture, ClaimDraft]> {
  const f = await Fixture.create(t); await seed(f); const claim = draft(); if (update) {const original = await withDb(f.store, db => claims.saveClaimFrom(sql(), new Static(), false, db, structuredClone(claim))); claim.id = original.id; claim.expectedRevision = 1n; claim.statement = 'First requested edit';}
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.evidence-write', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
  for (const suffix of ['claim', 'revision', 'update', 'insert', 'history', 'link-upsert', 'link-lookup']) {const file = `evidence-write-${suffix}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));} for (const suffix of ['claims', 'source', 'sources', 'links']) {const file = `evidence-read-${suffix}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));} await f.configure(outputs, gate, false); return [f, claim];
}
function start(f: Fixture, claim: ClaimDraft) {const service = f.service, db = f.store.sharedAgentConnection(), key = f.key; return tasks.spawn(() => service.evidenceWrite(db, key, {kind: 'create', claim, evidence: {anchorId: 'matrix-first-anchor', stance: 'context', rationale: 'Chosen source'}}));}
function counts(f: Fixture): Promise<readonly [bigint, bigint, bigint]> {return withDb(f.store, async db => {const statement = await db.prepare(SQL['evidence_write_waits.rs'][0]!); try {const row=(await readArrayRows(statement, []))[0];assert.ok(row);return [sqlInteger(row[0]),sqlInteger(row[1]),sqlInteger(row[2])] as const;} finally {await statement.finalize();}});}
async function finish(f: Fixture): Promise<void> {await f.service.shutdown(); await f.store.sharedAgentConnection().shutdown();}
async function failure(pending: Promise<unknown>): Promise<NativeHostError> {try {await pending;} catch (cause) {return cause as NativeHostError;} return assert.fail('expected original evidence failure');}
test('evidence_write_stance_wait_rolls_back_claim_prefix_releases_guard_and_rechecks_cas', async t => {
  const [f, claim] = await setup(t, true, [ready(), ready()], 1), id = claim.id; assert.ok(id !== null); const task = start(f, claim); assert.equal(await f.entered(1), true); assert.deepEqual(await counts(f), [1n, 1n, 0n]); const store = f.store.clone(); await timeout(tasks.spawnBlocking(() => withDb(store, async db => {assert.equal(db.inTransaction, false); const changed = {...draft(), id, expectedRevision: 1n, statement: 'Concurrent accepted edit'}; await claims.saveClaimFrom(sql(), new Static(), false, db, changed);})).promise, WAIT); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'revision_conflict'); assert.equal(error.currentRevision, 2n); assert.deepEqual(await counts(f), [1n, 2n, 0n]); await withDb(f.store, async db => {const statement = await db.prepare(SQL['evidence_write_waits.rs'][1]!); try {assert.equal((await readArrayRows(statement, []))[0]![0], 'Concurrent accepted edit');} finally {await statement.finalize();}}); await finish(f);
});
test('evidence_write_caller_loss_keeps_owned_atomic_save_after_stance_wait', async t => {
  const [f, claim] = await setup(t, false, [ready(), ready()], 1), task = start(f, claim); assert.equal(await f.entered(1), true); assert.deepEqual(await counts(f), [0n, 0n, 0n]); task.abort(); let canceled = false; try {await task.promise;} catch (cause) {canceled = tasks.isCancelled(cause);} assert.equal(canceled, true); await f.release(); await timeout((async () => {for (;;) {const value = await counts(f); if (value[0] === 1n && value[1] === 1n && value[2] === 1n) break; await delay(5);}})(), WAIT); await finish(f);
});
test('evidence_write_shutdown_during_stance_wait_leaves_no_partial_claim_or_history', async t => {
  const [f, claim] = await setup(t, false, [ready(), ready()], 1), task = start(f, claim); assert.equal(await f.entered(1), true); assert.deepEqual(await counts(f), [0n, 0n, 0n]); const stopping = new Promise<void>(resolve => {if (f.service.stopped.signal.aborted) resolve(); else f.service.stopped.signal.addEventListener('abort', () => resolve(), {once: true});}), service = f.service, shutdown = tasks.spawn(() => service.shutdown()); await timeout(stopping, WAIT); await f.release(); assert.equal((await failure(task.promise)).code, 'plugin_host_stopping'); await timeout(shutdown.promise, WAIT); assert.deepEqual(await counts(f), [0n, 0n, 0n]); await f.store.sharedAgentConnection().shutdown();
});
test('evidence_write_wrong_rejection_family_cannot_publish_claim', async t => {
  const output: CatalogOutput = {kind: 'evidenceWriteDecision', decision: {rejection: {kind: 'invalidStance', value: 'context'}}}, [f, claim] = await setup(t, false, [output], null), error = await failure(start(f, claim).promise); assert.equal(error.code, 'plugin_host_response_mismatch'); assert.deepEqual(await counts(f), [0n, 0n, 0n]); await finish(f);
});
test('evidence_write_failure_after_reentry_retains_allocated_id_and_unknown_rollback_fence', async t => {
  const [f, claim] = await setup(t, false, [ready(), ready()], 1), task = start(f, claim); assert.equal(await f.entered(1), true); assert.deepEqual(await counts(f), [0n, 0n, 0n]); await withDb(f.store, async db => {assert.equal(db.inTransaction, false); await db.exec(SQL['evidence_write_waits.rs'][2]!); originalSql(db).authorizer((context: {action: {kind: string; operation?: string}}) => context.action.kind === "Transaction" && context.action.operation === "Rollback" ? 'deny' : 'allow');}); await f.release(); const error = await failure(task.promise), value = decodeJsonValue(encodeJsonValue(error.toJSON())); assert.equal(requireJsonObject(requireJsonObject(value).evidenceWrite).outcome, 'unknown'); parseUuid(requireJsonString(requireJsonObject(requireJsonObject(value).evidenceWrite).objectId)); assert.ok(error.instanceId !== null && error.requestId !== null); await assert.rejects(f.store.connection()); assert.equal(Buffer.from(encodeJsonValue(value)).toString().includes('private-evidence'), false); await f.service.shutdown(); await assert.rejects(f.store.sharedAgentConnection().shutdown(), cause => String(cause).includes('data_recovery_required'));
});
