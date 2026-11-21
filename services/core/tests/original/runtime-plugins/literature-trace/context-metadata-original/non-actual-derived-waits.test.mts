import type {MutableDto} from "../../../serde-value.mts";
import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
import {originalSql} from "../../../sqlite-hooks.mts";
import {copyDto} from '../../../serde-value.mts';
/** All original derived_waits.rs Static trait methods, fixture helpers and seven cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {DerivedResearchViewDraftSerde, type DerivedResearchViewDraft, type DerivedValidationInputV1} from '@research-assistant/workbench-backend-sdk/derived-view';
import type {MatrixValidationInputV1} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as matrix from '../../../../../src/runtime-plugins/literature-matrix/index.mts';
import * as derived from '../../../../../src/runtime-plugins/literature-derived-view.mts';
import type {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import * as matrixFixture from './matrix-fixture.mts';
import {MATRIX_SQL, DERIVED_SQL} from './workflow-wait-fixtures.mts';
import {matrixSqlForTest, derivedSqlForTest} from './fixed-sql-test-sources.mts';
import {SQL} from './non-actual-derived-waits-resources.mts';
/** Rust's MatrixPolicy::validate and DerivedPolicy::validate dispatch on disjoint input kinds. */
class Static {
  validate(input: MatrixValidationInputV1 | DerivedValidationInputV1): void {
    switch (input.kind) {
      case 'matrix': assert.equal(input.draft.projectId, 'matrix-project'); break;
      case 'cell': assert.equal(input.draft.paperId, 'paper'); assert.equal(input.matrix.projectId, 'matrix-project'); break;
      case 'statement': assert.equal(input.statement.id, 'statement-one'); break;
      case 'header': assert.equal(input.draft.projectId, 'matrix-project'); assert.equal(input.draft.title, 'Manual comparison'); break;
      case 'input': assert.equal(input.ordinal, 0n); assert.equal(input.input.objectKind, 'matrix_cell'); break;
      case 'coverage': assert.equal(input.ordinal, 0n); assert.equal(input.snapshot.paperId, 'paper'); break;
      case 'item': assert.equal(input.ordinal, 0n); assert.equal(input.item.id, 'i'); break;
      case 'provenance': assert.fail('manual fixture preparation has no AI review stage');
    }
  }
  provenance(current: string, review: string): string {assert.equal(current, 'human_original'); assert.equal(review, 'accepted'); return 'human_original';}
}
function ready(): CatalogOutput {return {kind: 'derivedViewDecision', decision: {kind: 'validated', rejection: null}};}
async function setup(t: TestContext, update: boolean, gate: number): Promise<readonly [Fixture, MutableDto<DerivedResearchViewDraft>]> {
  const f = await Fixture.create(t); await matrixFixture.seed(f); const draft = await withDb(f.store, async db => {const sql = matrixSqlForTest(MATRIX_SQL), matrix_ = await matrix.saveMatrixFrom(sql, new Static(), false, db, matrixFixture.draft()), input = matrixFixture.cell(matrix_.id); input.coverageState = 'populated'; input.statements = [matrixFixture.statement()]; requireFixtureValue(input.statements[0]).evidenceAnchorIds = ['matrix-first-anchor']; const cell = await matrix.saveMatrixCellFrom(sql, new Static(), false, db, input), draft = copyDto(DerivedResearchViewDraftSerde.decode(encodeJsonValue({projectId: 'matrix-project', viewKind: 'taxonomy', title: 'Manual comparison', inputs: [{objectKind: 'matrix_cell', objectId: cell.id, objectRevision: 1n, selectionReason: 'Chosen'}], items: [{id: 'i', text: 'Synthetic synthesis', epistemicRole: 'synthesis', evidenceAnchorIds: ['matrix-first-anchor'], hasConflict: true}], reviewState: 'accepted', changeReason: 'manual'})));
    if (update) {const sql = derivedSqlForTest(DERIVED_SQL), view = await derived.saveDerivedViewFrom(sql, new Static(), false, db, copyDto(draft)); draft.id = view.id; draft.expectedRevision = 1n;} return draft;
  });
  const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.derived-views', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); for (const name of ['ids', 'insert', 'header', 'update', 'revision', 'view', 'input-snapshot']) {const file = `derived-view-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));} const outputs = [ready(), ready(), ready(), ready()]; if (update) outputs.push({kind: 'derivedViewDecision', decision: {kind: 'provenance', value: 'human_original'}}); await f.configure(outputs, gate, false); draft.title = 'Changed title'; return [f, draft];
}
function start(f: Fixture, draft: DerivedResearchViewDraft) {const service = f.service, db = f.store.sharedAgentConnection(), key = f.key; return tasks.spawn(() => service.derivedViews(db, key, {kind: 'save', draft}));}
async function finish(f: Fixture): Promise<void> {await f.service.shutdown(); await f.store.sharedAgentConnection().shutdown();}
async function failure(pending: Promise<unknown>): Promise<NativeHostError> {try {await pending;} catch (cause) {return cause as NativeHostError;} return assert.fail('expected original derived failure');}
test('derived_wait_releases_guard_and_rechecks_historical_input_scope', async t => {
  const [f, draft] = await setup(t, false, 2), cell = draft.inputs[0]!.objectId, task = start(f, draft); assert.equal(await f.entered(2), true); const store = f.store.clone(); await timeout(tasks.spawnBlocking(() => withDb(store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL[0]!); await db.run(SQL[1]!, [cell]);})).promise, WAIT); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'invalid_input'); assert.ok(error.message.includes('派生视图输入修订不在项目范围内')); assert.equal(await withDb(f.store, db => scalar(db, SQL[2]!)), 0n); await finish(f);
});
test('derived_provenance_wait_rolls_back_before_releasing_guard_and_rechecks_revision', async t => {
  const [f, draft] = await setup(t, true, 4), id = draft.id; assert.ok(id !== null); const task = start(f, draft); assert.equal(await f.entered(4), true); const store = f.store.clone(); await timeout(tasks.spawnBlocking(() => withDb(store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL[3]!, [id]);})).promise, WAIT); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'revision_conflict'); assert.equal(error.currentRevision, 2n); assert.equal(await withDb(f.store, db => scalar(db, SQL[4]!)), 1n); await finish(f);
});
test('derived_list_uses_fixed_reads_without_starting_a_child', async t => {
  const [f] = await setup(t, false, 0), result = await f.service.derivedViews(f.store.sharedAgentConnection(), f.key, {kind: 'list', projectId: 'matrix-project'}); assert.ok(result.kind === 'views' && result.value.length === 0); const slot = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {slot.release();} await finish(f);
});
test('derived_shutdown_cancels_validation_before_any_write', async t => {
  const [f, draft] = await setup(t, false, 0), task = start(f, draft); assert.equal(await f.entered(0), true); const stopping = new Promise<void>(resolve => {if (f.service.stopped.signal.aborted) resolve(); else f.service.stopped.signal.addEventListener('abort', () => resolve(), {once: true});}), service = f.service, shutdown = tasks.spawn(() => service.shutdown()); await timeout(stopping, WAIT); await f.release(); assert.equal((await failure(task.promise)).code, 'plugin_host_stopping'); await timeout(shutdown.promise, WAIT); assert.equal(await withDb(f.store, db => scalar(db, SQL[5]!)), 0n); await f.store.sharedAgentConnection().shutdown();
});
test('derived_caller_loss_keeps_the_owned_save_until_settled', async t => {
  const [f, draft] = await setup(t, false, 0), task = start(f, draft); assert.equal(await f.entered(0), true); task.abort(); let canceled = false; try {await task.promise;} catch (cause) {canceled = tasks.isCancelled(cause);} assert.equal(canceled, true); await f.release(); await timeout((async () => {for (;;) {if (await withDb(f.store, db => scalar(db, SQL[6]!)) === 1n) break; await delay(5);}})(), WAIT); await finish(f);
});
test('derived_response_family_mismatch_cannot_write', async t => {
  const [f, draft] = await setup(t, false, 0); await f.configure([{kind: 'derivedViewDecision', decision: {kind: 'provenance', value: 'human_original'}}], null, false); const error = await failure(start(f, draft).promise); assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(await withDb(f.store, db => scalar(db, SQL[7]!)), 0n); await finish(f);
});
test('derived_provenance_pause_with_unconfirmed_rollback_fences_without_host_wait', async t => {
  const [f, draft] = await setup(t, true, 4), id = draft.id; assert.ok(id !== null); await withDb(f.store, async db => {originalSql(db).authorizer((context: {action: {kind: string; operation?: string}}) => context.action.kind === "Transaction" && context.action.operation === "Rollback" ? 'deny' : 'allow');}); const error = await failure(timeout(start(f, draft).promise, WAIT)), diagnostic = error.derivedView!; assert.equal(diagnostic.outcome, 'unknown'); assert.equal(diagnostic.objectId, id); assert.ok(diagnostic.rollbackError !== null); await assert.rejects(f.store.connection()); assert.equal((await f.lifecycle()).split(/\r?\n/).some(line => line === 'call 4'), false); await f.service.shutdown(); await assert.rejects(f.store.sharedAgentConnection().shutdown(), cause => String(cause).includes('data_recovery_required'));
});
