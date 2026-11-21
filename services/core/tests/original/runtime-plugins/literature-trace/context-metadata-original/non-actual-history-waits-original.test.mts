import {record as requireFixtureRecord} from "../../../serde-value.mts";
import {type MutableDto, copyDto} from '../../../serde-value.mts';
/** Complete original analysis_history_waits.rs helpers and all three cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {HistoryInputV1Serde, HistoryResultV1Serde, type HistoryRequestV1} from '@research-assistant/workbench-backend-sdk/analysis-history';
import {CatalogOutputSerde,type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readSelected} from '../../../../../src/runtime-plugins/literature-analysis/commands.mts';
import {PaperAnalysisWorkflowManager} from '../../../../../src/runtime-plugins/literature-analysis/manager.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {Fixture, tasks, withDb, timeout, WAIT, failure, hostAbsent, encodePayload} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
function request(): HistoryRequestV1 {return {kind: 'latest', paperId: 'paper'};}
function response(): MutableDto<CatalogOutput> {return copyDto<CatalogOutput>({kind: 'analysisHistory', outcome: {input: {cborBase64: encodePayload({request: request(), workflow: null}, HistoryInputV1Serde)}, resultCborBase64: encodePayload({Ok: null}, HistoryResultV1Serde)}},CatalogOutputSerde);}
async function configure(f: Fixture, outputs: readonly CatalogOutput[], gate: number | null): Promise<void> {
  const directory = path.join(f.package_.path, 'writing'), manifest = path.join(directory, 'manifest.json'), value = await readManifest(manifest); array(value.provides).push({id: 'literature.analysis-history', version: 1n}); await fs.writeFile(manifest, encodeJsonValue(value));
  for (const name of ['workflow', 'latest', 'turns', 'attempts']) {const file = `analysis-history-${name}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(directory, 'data', file));} await f.configure(outputs, gate, false);
}
function read(f: Fixture) {return readSelected(f.store.clone(), PaperAnalysisWorkflowManager.default(), request());}
test('history_absent_capability_and_changed_resource_fail_before_host_without_fallback', async t => {
  const f = await Fixture.create(t); await f.bind(); let diagnostic = await failure(read(f)); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_capability_unavailable'); await hostAbsent(f);
  await configure(f, [response()], null); await fs.writeFile(path.join(f.package_.path, 'writing/data/analysis-history-latest.v1.sql'), SQL['analysis_history_waits.rs'][0]!); diagnostic = await failure(read(f)); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_package_unavailable'); assert.equal(requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).outcome, 'notStarted'); await hostAbsent(f);
  await f.bind(); diagnostic = await failure(read(f)); assert.equal(requireFixtureRecord(diagnostic).code, 'runtime_plugin_data_digest_mismatch'); assert.equal(requireFixtureRecord(requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).dataError).resourceId, 'literature.analysis-history.latest'); await hostAbsent(f); await f.service.shutdown();
});
test('history_rejects_wrong_echo_kind_and_result_tree_with_actual_request_identity', async t => {
  for (let mode = 0; mode < 3; mode += 1) {
    const f = await Fixture.create(t); let wrong = response(); assert.equal(wrong.kind, 'analysisHistory');
    switch (mode) {case 0: wrong.outcome.input.cborBase64 = encodePayload({request: {kind: 'latest', paperId: 'other'}, workflow: null}, HistoryInputV1Serde); break; case 1: wrong.outcome.resultCborBase64 = encodePayload({Err: 'notFound'}, HistoryResultV1Serde); break; default: wrong = await f.response();}
    await configure(f, [wrong], null); const diagnostic = await failure(read(f)); assert.equal(requireFixtureRecord(diagnostic).code, 'plugin_host_response_mismatch'); assert.equal(requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).packageKey, f.key); assert.ok(typeof requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).instanceId === 'string'); assert.ok(typeof requireFixtureRecord(requireFixtureRecord(diagnostic).nativeFailure).nativeRequestId === 'string'); await hostAbsent(f); await f.service.shutdown();
  }
});
test('history_detached_waiter_releases_database_and_shutdown_drains_native_owner', async t => {
  const f = await Fixture.create(t); await configure(f, [response()], 0); const store = f.store.clone(), caller = tasks.spawn(() => readSelected(store, PaperAnalysisWorkflowManager.default(), request())), entered = await f.entered(0); caller.abort(); const canceled = tasks.isCancelled(await failure(caller.promise)), writerStore = f.store.clone(), independent = await timeout(tasks.spawnBlocking(() => withDb(writerStore, async db => (await db.run(SQL['analysis_history_waits.rs'][1]!)).changes)).promise, WAIT);
  let shutdownError: unknown = null; try {await timeout(f.service.shutdown(), WAIT);} catch (cause) {shutdownError = cause;} await f.release(); assert.equal(entered, true); assert.equal(canceled, true); assert.equal(independent, 1n); if (shutdownError !== null) throw shutdownError; await hostAbsent(f); assert.equal(requireFixtureRecord((await failure(read(f)))).code, 'plugin_host_stopping');
});
