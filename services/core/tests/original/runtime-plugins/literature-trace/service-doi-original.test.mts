import {object as requireJsonObject} from "../../serde-value.mts";
import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** Complete original DOI completion tests with the original managed child, not Native policy tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {failure} from '../native/package-original-fixture.mts';
import type {Database} from '../../../../src/data-interface/database.mts';
import type {MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import {Fixture, tasks, wait, SQL, CatalogInputSerde, CatalogDraftSerde, decodeJsonValue, encodeJsonValue, type CatalogInput} from './service-doi-original-fixture.mts';
const unix = {skip: process.platform === 'win32'};
function current(input: CatalogInput) {assert.equal(input.kind, 'doiPreview'); if (input.kind !== 'doiPreview') assert.fail('not DOI'); assert.equal(input.input.kind, 'candidate'); if (input.input.kind !== 'candidate') assert.fail('not Candidate'); assert.ok(input.input.current); return input.input.current;}
async function rows(database: Database, sql: string, args: readonly unknown[] = []) {return database.withGuard(async guard => {const statement = await guard.raw.prepare(sql); try {return (await readArrayRows(statement, args));} finally {await statement.finalize();}});}
async function assertStored(database: Database, preview: MetadataPreviewV1, resultId: string, jobState: string): Promise<void> {
  const stored = (await rows(database, SQL.tests[2]!, [preview.id, resultId]))[0]!;
  assert.deepEqual(stored, ['survivor', preview.sourceKind, '10.1000/synthetic', Buffer.from(CatalogDraftSerde.encode(preview.draft)).toString(), '{"synthetic":true}']);
  assert.equal((await rows(database, SQL.tests[3]!, [preview.importJobId]))[0]![0], jobState);
  assert.deepEqual((await rows(database, SQL.tests[4]!, [resultId]))[0], ['pending', '10.1000/synthetic', ' Raw DOI input ']);
  assert.deepEqual((await rows(database, SQL.tests[5]!))[0], [1n, 1n]);
}
test('managed_candidate_wait_releases_guard_for_actual_core_note_save', unix, async t => {
  const fixture = await Fixture.create(t, false), originalNote = await fixture.data.note(), task = fixture.start(), [, input] = await fixture.entered(1);
  assert.equal(tasks.isFinished(task), false); const saved = await fixture.saveNote(); assert.notDeepEqual(saved, originalNote); assert.equal(tasks.isFinished(task), false); assert.deepEqual(await fixture.counts(), [0n, 0n, 0n]);
  const expected = await fixture.release(1, input, false), preview = await wait(task.promise); assert.deepEqual(preview, expected); assert.deepEqual(await fixture.counts(), [1n, 1n, 1n]); await assertStored(fixture.data.db, preview, fixture.resultId, 'queued'); await wait(fixture.service.shutdown()); await fixture.assertCleaned(); assert.deepEqual(await fixture.steps(), ['initialize', 'candidate', 'shutdown']);
  const resultId = fixture.resultId, cold = await fixture.cold(); assert.deepEqual(await cold.note(), saved); await assertStored(cold.db, preview, resultId, 'interrupted');
});
test('changed_related_readset_reprepares_only_candidate_same_ids_and_writes_once', unix, async t => {
  const fixture = await Fixture.create(t, false), task = fixture.start(), [firstFrame, firstInput] = await fixture.entered(1), firstCurrent = current(firstInput);
  assert.deepEqual(firstCurrent.related!.metadataSources.rows, [[{kind: 'text', value: 'title'}, {kind: 'text', value: 'doi.org:csl-json'}, {kind: 'integer', value: 0n}]]);
  const saved = await fixture.saveNote(); await fixture.data.read(db => db.run(SQL.tests[0]!)); const stale = await fixture.release(1, firstInput, false), [secondFrame, secondInput] = await fixture.entered(2);
  assert.equal(tasks.isFinished(task), false); assert.deepEqual(await fixture.counts(), [0n, 0n, 0n]); assert.equal(firstFrame.instanceId, secondFrame.instanceId); assert.notEqual(firstFrame.requestId, secondFrame.requestId);
  const secondCurrent = current(secondInput); assert.deepEqual(firstCurrent.main, secondCurrent.main); assert.deepEqual(firstCurrent.related!.creators, secondCurrent.related!.creators); assert.notDeepEqual(firstCurrent.related!.metadataSources, secondCurrent.related!.metadataSources);
  const firstEcho = decodeJsonValue(CatalogInputSerde.encode(firstInput)), secondEcho = decodeJsonValue(CatalogInputSerde.encode(secondInput)); requireJsonObject(requireJsonObject(firstEcho).input).current = null; requireJsonObject(requireJsonObject(secondEcho).input).current = null; assert.deepEqual(firstEcho, secondEcho);
  const expected = await fixture.release(2, secondInput, false); assert.equal(expected.id, stale.id); assert.equal(stale.diffs[0]!.userConfirmed, false); assert.equal(expected.diffs[0]!.userConfirmed, true);
  const preview = await wait(task.promise); assert.deepEqual(preview, expected); assert.deepEqual(await fixture.counts(), [1n, 1n, 1n]); assert.deepEqual(await fixture.data.note(), saved); await assertStored(fixture.data.db, preview, fixture.resultId, 'queued'); await wait(fixture.service.shutdown()); await fixture.assertCleaned(); assert.deepEqual(await fixture.steps(), ['initialize', 'candidate', 'candidate', 'shutdown']);
  const resultId = fixture.resultId, cold = await fixture.cold(); assert.deepEqual(await cold.note(), saved); await assertStored(cold.db, preview, resultId, 'interrupted'); assert.equal((await rows(cold.db, SQL.tests[1]!))[0]![0], 1n);
});
test('wrong_echo_writes_no_candidate_and_retires_actual_owned_host', unix, async t => {
  const fixture = await Fixture.create(t, true), note = await fixture.data.note(), changes = await fixture.data.read(async db => db.totalChanges), task = fixture.start(), [request, input] = await fixture.entered(1); await fixture.release(1, input, true);
  const error = await failure(() => wait(task.promise)); assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.packageKey, fixture.key); assert.equal(error.instanceId, fixture.instance); assert.equal(error.requestId, request.requestId); assert.equal(error.signal, 9); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${String(error)}`);
  const progress = error.importJobs!; assert.equal(progress.phase, 'candidate-projection'); assert.equal(progress.headerCommitted, true); assert.equal(progress.jobId, fixture.jobId); assert.equal(progress.resultId, fixture.resultId); assert.equal(progress.candidateInsertReturned, null);
  assert.deepEqual(await fixture.counts(), [0n, 0n, 0n]); assert.equal(await fixture.data.read(async db => db.totalChanges), changes); assert.deepEqual(await fixture.data.note(), note);
  const diagnostic = Buffer.from(encodeJsonValue(error.toJSON())).toString(); for (const private_ of ['wrong-candidate-echo', 'Synthetic DOI candidate', 'Preserved synthetic duplicate Core body', '{"synthetic":true}']) assert.equal(diagnostic.includes(private_), false);
  await fixture.assertCleaned(); await wait(fixture.service.shutdown()); assert.deepEqual(await fixture.steps(), ['initialize', 'candidate']); const cold = await fixture.cold(); assert.deepEqual(await cold.note(), note); assert.equal((await rows(cold.db, SQL.tests[6]!))[0]![0], 0n);
});
