/** Full original matrix_waits.rs ready/setup/start/matrix/finish helpers and all five cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {MatrixRequest} from '../../../../../src/runtime-plugins/literature-matrix/index.mts';
import type {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {tasks} from '../service-reference-original-fixture.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {Fixture, timeout, WAIT} from './fixture.mts';
import {withDb} from './data.mts';
import {seed, draft, cell, statement} from './matrix-fixture.mts';
import {SQL} from './non-actual-matrix-evidence-resources.mts';
function ready(): CatalogOutput {return {kind: 'evidenceMatrixValidation', decision: {rejection: null}};}
async function setup(t: TestContext, outputs: readonly CatalogOutput[], gate: number): Promise<Fixture> {const f = await Fixture.create(t); await seed(f); const directory = path.join(f.package_.path, 'writing'), file = path.join(directory, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.evidence-matrix', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest)); for (const name of ['ids', 'cell-header', 'cell-keys', 'insert', 'header', 'update', 'revision', 'cell-insert', 'cell-update', 'cell-revision', 'matrix', 'cell', 'project-belongs', 'anchor-belongs']) {const file = `evidence-matrix-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));} await f.configure(outputs, gate, false); return f;}
function start(f: Fixture, request: MatrixRequest) {const service = f.service, db = f.store.sharedAgentConnection(), key = f.key; return tasks.spawn(() => service.evidenceMatrix(db, key, request));}
async function matrix(f: Fixture): Promise<string> {const value = await start(f, {kind: 'save', draft: draft()}).promise; assert.equal(value.kind, 'matrix', 'wrong matrix result'); if (value.kind !== 'matrix') assert.fail('wrong matrix result'); return value.value.id;}
async function finish(f: Fixture): Promise<void> {await f.service.shutdown(); await f.store.sharedAgentConnection().shutdown();}
async function failure(pending: Promise<unknown>): Promise<NativeHostError> {try {await pending;} catch (cause) {return cause as NativeHostError;} return assert.fail('expected original matrix failure');}
test('matrix_wait_releases_core_guard_and_rejects_changed_matrix_before_cell_write', async t => {
  const f = await setup(t, [ready(), ready()], 1), id = await matrix(f), task = start(f, {kind: 'saveCell', draft: cell(id)}); assert.equal(await f.entered(1), true); const store = f.store.clone(), changed = tasks.spawnBlocking(() => withDb(store, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['matrix_waits.rs'][0]!, [id]);})); await timeout(changed.promise, WAIT); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'plugin_host_source_changed'); assert.ok(error.requestId !== null); assert.equal(await withDb(f.store, db => scalar(db, SQL['matrix_waits.rs'][1]!)), 0n); await finish(f);
});
test('matrix_later_statement_wait_rechecks_prior_anchor_before_any_write', async t => {
  const f = await setup(t, [ready(), ready(), ready(), ready()], 3), id = await matrix(f), value = cell(id), first = statement(), second = {...structuredClone(first), id: 'second'}; value.coverageState = 'populated'; value.statements = [first, second]; const task = start(f, {kind: 'saveCell', draft: value}); assert.equal(await f.entered(3), true); const store = f.store.clone(); await timeout(tasks.spawnBlocking(() => withDb(store, db => db.run(SQL['matrix_waits.rs'][2]!))).promise, WAIT); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'invalid_input'); assert.ok(error.message.includes('当前单元的论文')); assert.equal(await withDb(f.store, db => scalar(db, SQL['matrix_waits.rs'][3]!)), 0n); await finish(f);
});
test('matrix_rejects_wrong_rule_reply_without_writes_or_static_fallback', async t => {
  const output: CatalogOutput = {kind: 'evidenceMatrixValidation', decision: {rejection: 'cell'}}, f = await setup(t, [output], 0), task = start(f, {kind: 'save', draft: draft()}); assert.equal(await f.entered(0), true); await f.release(); const error = await failure(task.promise); assert.equal(error.code, 'plugin_host_response_mismatch'); assert.ok(error.requestId !== null); assert.equal(await withDb(f.store, db => scalar(db, SQL['matrix_waits.rs'][4]!)), 0n); await finish(f);
});
test('matrix_caller_loss_retains_owned_operation_until_original_save_finishes', async t => {
  const f = await setup(t, [ready()], 0), task = start(f, {kind: 'save', draft: draft()}); assert.equal(await f.entered(0), true); task.abort(); let canceled = false; try {await task.promise;} catch (cause) {canceled = tasks.isCancelled(cause);} assert.equal(canceled, true); await f.release(); await timeout((async () => {for (;;) {if (await withDb(f.store, db => scalar(db, SQL['matrix_waits.rs'][5]!)) === 1n) break; await delay(5);}})(), WAIT); await finish(f);
});
test('matrix_shutdown_cancels_pending_validation_before_the_original_writer', async t => {
  const f = await setup(t, [ready()], 0), task = start(f, {kind: 'save', draft: draft()}); assert.equal(await f.entered(0), true); const stopping = new Promise<void>(resolve => {if (f.service.stopped.signal.aborted) resolve(); else f.service.stopped.signal.addEventListener('abort', () => resolve(), {once: true});}), service = f.service, shutdown = tasks.spawn(() => service.shutdown()); await timeout(stopping, WAIT); await f.release(); assert.equal((await failure(task.promise)).code, 'plugin_host_stopping'); await timeout(shutdown.promise, WAIT); assert.equal(await withDb(f.store, db => scalar(db, SQL['matrix_waits.rs'][6]!)), 0n); await f.store.sharedAgentConnection().shutdown();
});
