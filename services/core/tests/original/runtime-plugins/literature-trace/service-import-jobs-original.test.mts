import {originalSql} from '../../sqlite-hooks.mts';
import {sqlText} from '../../sqlite-values.mts';
import {copyDto} from "../../serde-value.mts";
import {object as requireJsonObject} from "../../serde-value.mts";
import {allArrays as readArrayRows} from '../../../../src/storage/positional-sql.mts';
/** Complete original three import-job service tests and committed_state/sql_state helpers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadDocumentValue, saveDocumentIn} from '../../../../src/notes/index.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {failure} from '../native/package-original-fixture.mts';
import {Fixture, tasks, timeout, WAIT, PAGE, sleep, exists, SAVED_ID, encodeJsonValue, decodeJsonValue} from './service-import-jobs-original-fixture.mts';
import {SQL} from './service-import-jobs-original-resources.mts';
const unix = {skip: process.platform === 'win32'};
async function rows(db: Connection, sql: string, args: readonly unknown[] = []) {const statement = await db.prepare(sql); try {return (await readArrayRows(statement, args));} finally {await statement.finalize();}}
async function probe<T>(pending: Promise<T>, milliseconds: number) {try {return {timedOut: false, result: {ok: true, value: await timeout(pending, milliseconds)}} as const;} catch (error) {if (tasks.isElapsed(error)) return {timedOut: true} as const; return {timedOut: false, result: {ok: false, error}} as const;}}
async function sqlState(db: Connection) {
  const jobs = (await rows(db, SQL.state[0]!)).map(row => {for (const i of [0, 1, 2, 6, 7]) assert.equal(typeof row[i], 'string'); for (const i of [3, 4, 5]) assert.equal(typeof row[i], 'bigint'); return [...row.slice(0, 5), row[5] !== 0n, ...row.slice(6)];});
  const results = (await rows(db, SQL.state[1]!)).map(row => {for (const i of [0, 1, 2, 3, 4, 7, 8]) assert.equal(typeof row[i], 'string'); for (const i of [5, 6]) assert.ok(row[i] === null || typeof row[i] === 'string'); return row;});
  const items = (await rows(db, SQL.state[2]!)).map(row => {assert.ok(row.every(value => typeof value === 'string')); return row;}); const fts = (await rows(db, SQL.state[3]!, [SAVED_ID]))[0]![0]; assert.equal(typeof fts, 'bigint'); return {jobs, results, items, fts};
}
async function committedState(fixture: Fixture) {const state = await fixture.data.read(sqlState); assert.equal(state.jobs[0]![1], 'completed'); assert.equal(state.jobs[0]![2], 'bibtex'); assert.equal(state.jobs[0]![3], 1n); assert.equal(state.jobs[0]![4], 1n); assert.equal(state.results.length, 1); assert.equal(state.results[0]![4], 'imported'); assert.equal(state.results[0]![5], SAVED_ID); assert.equal(state.items.length, 1); assert.equal(state.items[0]![0], SAVED_ID); assert.equal(state.fts, 1n); const raw = decodeJsonValue(Buffer.from(sqlText(state.results[0]![3]))); assert.equal(requireJsonObject(raw).sourceKind, 'original-raw-source'); return state;}
async function cleaned(fixture: Fixture) {const slot = await fixture.service.hostMutex.acquire(); try {assert.equal(fixture.service.host, null);} finally {slot.release();} assert.ok(!await exists(fixture.directory) && !await exists(fixture.executable));}
function start(f: Fixture) {const service = f.service, database = f.data.db, key = f.key, draft = structuredClone(f.draft); return tasks.spawn(() => service.applyImportJobs(database, key, {kind: 'bibtex', drafts: [draft]}));}
test('held_real_prepare_allows_the_original_core_note_writer_before_batch_dispatch', unix, async t => {
  const fixture = await Fixture.create(t, true), client = start(fixture); await fixture.prepareSeen(); const database = fixture.data.db;
  const writer = tasks.spawnBlocking(() => database.withGuard(async guard => {const db = guard.raw, revision = (await rows(db, SQL.tests[0]!, [PAGE]))[0]![0] as bigint; await db.exec('BEGIN'); try {const document = copyDto(await loadDocumentValue(db, PAGE)); document.blocks[0]!.content = {kind: 'inline', items: [{type: 'text', text: 'Core note saved during synthetic native preparation', styles: []}]}; await saveDocumentIn(db, {document, expectedRevision: revision, saveReason: 'manual'}); await db.exec('COMMIT');} catch (cause) {await db.exec('ROLLBACK'); throw cause;}}));
  const access = await probe(writer.promise, 2000); await fixture.releasePrepare(); let wasAvailable: boolean; if (access.timedOut) {await timeout(writer.promise); wasAvailable = false;} else {if (!access.result.ok) throw access.result.error; wasAvailable = true;}
  const error = await failure(() => timeout(client.promise)); assert.equal(error.code, 'plugin_host_exited'); assert.equal(error.exitCode, 41); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${String(error)}`); const progress = error.importJobs!; assert.equal(progress.headerCommitted, true); assert.equal(progress.completedResultUpdates, 1n); assert.notEqual(progress.jobId, null); assert.deepEqual(progress.lastSave, {status: 'committed', itemId: SAVED_ID}); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); await cleaned(fixture); await timeout(fixture.service.shutdown()); assert.ok(wasAvailable, 'Core DB/admission guard crossed native preparation await'); const note = Buffer.from(NoteDocumentSerde.encode(await fixture.data.note())).toString(); assert.ok(note.includes('Core note saved during synthetic native preparation')); await committedState(fixture); await fixture.data.db.shutdown();
});
test('aborted_wait_keeps_one_batch_and_shutdown_waits_for_sql_then_real_cold_reopen', unix, async t => {
  const fixture = await Fixture.create(t, true), note = await fixture.data.note(), [enteredTx, enteredRx] = tasks.channel<void>(), [releaseTx, releaseRx] = tasks.channel<void>(), attempts = new BigUint64Array(new SharedArrayBuffer(8));
  await fixture.data.read(async db => {originalSql(db).createScalarFunction('test_import_batch_barrier', 0, {deterministic: false}, async () => {Atomics.add(attempts, 0, 1n); enteredTx.send(undefined); await releaseRx.recv(); return 0n;}); await db.exec(SQL.tests[1]!);});
  const client = start(fixture); await fixture.prepareSeen(); await fixture.releasePrepare(); await timeout(tasks.spawnBlocking(() => enteredRx.recvTimeout(WAIT)).promise); client.abort(); let cancelled: unknown; try {await client.promise;} catch (cause) {cancelled = cause;}
  const hostProbe = fixture.service.hostMutex.tryAcquire(), retainedOwner = hostProbe === null; hostProbe?.release(); const service = fixture.service, shutdown = tasks.spawn(() => service.shutdown()); await timeout((async () => {while (!fixture.service.stopping) await sleep(5);})());
  const held = await probe(shutdown.promise, 100); releaseTx.send(undefined); const waited = held.timedOut, result = held.timedOut ? await timeout(shutdown.promise).then(value => ({ok: true, value} as const), (error: unknown) => ({ok: false, error} as const)) : held.result;
  assert.ok(tasks.isCancelled(cancelled)); assert.ok(retainedOwner, 'client abort released the accepted host/SQL owner'); assert.ok(waited, 'shutdown completed before actual batch SQL was released'); if (!result.ok) throw result.error; assert.equal(Atomics.load(attempts, 0), 1n); await cleaned(fixture); assert.deepEqual(await fixture.data.note(), note); const state = await committedState(fixture); tasks.releaseOwner(fixture.service); const reopened = await fixture.data.reopen(); assert.deepEqual(await reopened.note(), note); assert.deepEqual(await reopened.read(sqlState), state); await reopened.db.shutdown();
});
test('cancel_zero_not_found_is_domain_but_nonzero_false_not_found_retires_real_host', unix, async t => {
  for (const [id, exists_, expected] of [['missing-job', false, 'not_found'], ['cancel-target', true, 'plugin_host_response_mismatch']] as const) {
    const fixture = await Fixture.create(t, false), note = await fixture.data.note(); if (exists_) await fixture.data.read(db => db.run(SQL.tests[2]!, [id]));
    const error = await failure(() => timeout(fixture.service.applyImportJobs(fixture.data.db, fixture.key, {kind: 'cancel', id}))); assert.equal(error.code, expected); assert.equal(error.packageKey, fixture.key); assert.ok(error.instanceId !== null && error.requestId !== null); assert.equal(error.cleanupError, null, `safe cleanup diagnostic: ${String(error)}`); assert.equal(error.importJobs!.jobId, id);
    if (exists_) {await cleaned(fixture); assert.equal(await fixture.data.read(async db => (await rows(db, SQL.tests[3]!, [id]))[0]![0]), 1n);} else {const slot = await fixture.service.hostMutex.acquire(); try {assert.notEqual(fixture.service.host, null, 'valid domain NotFound retired a healthy host');} finally {slot.release();}}
    assert.deepEqual(await fixture.data.note(), note); await timeout(fixture.service.shutdown()); await fixture.data.db.shutdown();
  }
});
