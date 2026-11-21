import {withDbGuard} from './data.mts';
/** Complete original docling.rs fixture and both cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
import {DoclingRowInputV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-workflow/docling';
import {AiError} from '../../../../../src/ai/error.mts';
import * as runs from '../../../../../src/ai/generation-support.mts';
import {scalar} from '../../../ai/repository-original/fixture.mts';
import {resourceDirectory} from '../data-original-fixture.mts';
import {seededTask} from './actual-analysis-overview-fixture.mts';
import * as fixtures from './workflow-wait-fixtures.mts';
import {Fixture, tasks, withDb, timeout, WAIT, output, configure, failure, nativeFailure, timedJoin, stopping, hostAbsent, encodePayload} from './workflow-wait-original-fixture.mts';
import {SQL} from './non-actual-workflow-history-resources.mts';
async function fixture(t: TestContext) {
  const f = await Fixture.create(t), [credentials, input] = await seededTask(f), task = await fixtures.task(input), [run, items] = await withDbGuard(f.store, async guard => {const db=guard.raw;
    const preview = await fixtures.preview(db, credentials, task); task.confirmedScopeHash = preview.scopeHash; task.cloudConsentVersion = 'ai-cloud-consent-v1'; const identities = new runs.RunCreateIdentities(task, randomUUID(), null), run = await runs.insertPreparedRunGuarded(guard, task, null, identities, db => fixtures.preview(db, credentials, task), () => {throw new AiError('CapabilityUnavailable', 'literature_library.paper_generation_source');});
    const items = (await fixtures.context()).contextItems; return [run, items] as const;
  }); return [f, run, items] as const;
}
test('docling_wait_releases_the_original_guard_and_rejects_changed_title', async t => {
  const [f, run, items] = await fixture(t), input = {kind: 'doclingRow' as const, inputCborBase64: encodePayload({runId: run.id, item: structuredClone(items[0]!)}, DoclingRowInputV1Serde)}, row = await fixtures.doclingRow(run.id, items[0]!); assert.ok(row); const reply = output(input, {kind: 'doclingRow', decision: {kind: 'ready', row}});
  for (const suffix of ['existing', 'title', 'bundle', 'anchor', 'item', 'context']) {const file = `analysis-docling-evidence-${suffix}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(f.package_.path, 'writing/data', file));}
  await configure(f, structuredClone(reply)); await f.configure([reply], 0, false); const owner = f.service, store = f.store.clone(), key = f.key, call = tasks.spawn(() => owner.persistAnalysisDoclingEvidence(store, key, run, items, new Map())), entered = await f.entered(0), writerStore = f.store.clone(), writer = tasks.spawnBlocking(() => withDb(writerStore, async db => {assert.equal(db.inTransaction, false); await db.run(SQL['analysis_workflow_waits/docling.rs'][0]!);})), available = await timedJoin(writer.promise);
  await f.release(); const error = await failure(timeout(call.promise, WAIT)); let released; if (available.kind === 'finished') released = available.result.ok; else {await writer.promise; released = false;}
  await f.service.shutdown(); assert.equal(entered, true); assert.equal(released, true, 'Core owns the database throughout the Native wait'); const diagnostic = nativeFailure(error); assert.equal(diagnostic.code, 'plugin_host_source_changed'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.requestId !== null);
  await withDb(f.store, async db => {assert.equal(db.inTransaction, false); assert.equal(await scalar(db, SQL['analysis_workflow_waits/docling.rs'][1]!), 0n);});
});
test('accepted_docling_evidence_retains_ownership_after_caller_loss_and_drains_on_shutdown', async t => {
  for (const close of [false, true]) {
    const [f, run, items] = await fixture(t), outputs = [];
    for (const item of items) {const input = {kind: 'doclingRow' as const, inputCborBase64: encodePayload({runId: run.id, item: structuredClone(item)}, DoclingRowInputV1Serde)}, row = await fixtures.doclingRow(run.id, item); outputs.push(output(input, {kind: 'doclingRow', decision: row === null ? {kind: 'skipped'} : {kind: 'ready', row}}));}
    for (const suffix of ['existing', 'title', 'bundle', 'anchor', 'item', 'context']) {const file = `analysis-docling-evidence-${suffix}.v1.sql`; await fs.copyFile(path.join(resourceDirectory(), file), path.join(f.package_.path, 'writing/data', file));}
    await configure(f, structuredClone(outputs[0]!)); await f.configure(outputs, 0, false); const owner = f.service, store = f.store.clone(), key = f.key, caller = tasks.spawn(() => owner.persistAnalysisDoclingEvidence(store, key, run, items, new Map())); assert.equal(await f.entered(0), true); caller.abort(); assert.equal(tasks.isCancelled(await failure(caller.promise)), true); assert.equal(f.service.doiOperations.tryWrite(), null, 'the accepted operation retains its original service lease');
    if (close) {const stopped = stopping(f), shutdown = tasks.spawn(() => owner.shutdown()); await timeout(stopped, WAIT); await f.release(); await timeout(shutdown.promise, WAIT); await hostAbsent(f);}
    else {await f.release(); const drained = await timeout(f.service.doiOperations.write(), WAIT); drained.release(); await f.service.shutdown();}
    await withDb(f.store, async db => {assert.equal(db.inTransaction, false); assert.equal(await scalar(db, SQL['analysis_workflow_waits/docling.rs'][2]!), close ? 0n : 1n);});
  }
});
