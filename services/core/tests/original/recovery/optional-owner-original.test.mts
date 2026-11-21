/** Complete original optional_owner.rs five cases, retaining all three ignored actual-package gates. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {sources as coreSources} from '../../../src/app/core-sources.mts';
import {StorageError} from '../../../src/storage/error.mts';
import {NativeHostError} from '../../../src/runtime-plugins/native/index.mts';
import * as notes from '../../../src/notes/hbs.mts';
import {openDatabase} from '../notes/document-save-fixture.mts';
import {temporaryDirectory} from '../platform/service-original-fixture.mts';
import {AppStore, AppStorePorts, RuntimeEvents, RuntimePluginCatalog, LiteratureTraceService, AgentSessionService, readTurnOutcome, open, paths, state, assertRetained, saveCoreNote, close, pendingCompletion, nativeSources, tuple, withDb} from './optional-owner-original-fixture.mts';
import {SQL} from './optional-owner-original-sql.mts';
const actualPackage = {skip: 'requires explicit independent native package root and exact key'};
test('missing_owner_preserves_pending_completion_and_real_service_recovery_until_restored', async t => {
  for (const originalCause of [false, true]) {
    const directory = await temporaryDirectory(t), [run, conversation, turn] = await pendingCompletion(directory, originalCause); let store = await open(directory, {}), service = await AgentSessionService.fromAppStore(store), first = await state(store, run);
    assert.equal(first[0], 'validating'); assert.equal(first[1], originalCause ? 'storage_error' : 'capability_unavailable'); if (originalCause) assert.equal(first[2], 'original local failure'); await assertRetained(store, conversation, turn, false);
    const page = randomUUID(), operation = randomUUID(), note = await saveCoreNote(store, page, operation); await withDb(store, db => db.run(SQL.owner[4], [run])); await close(store, service);
    store = await open(directory, {}); service = await AgentSessionService.fromAppStore(store); const second = await state(store, run); assert.deepEqual(second.slice(0, 3), first.slice(0, 3)); assert.equal(second[3], 'first-missing-owner-startup'); await assertRetained(store, conversation, turn, false);
    assert.deepEqual(await withDb(store, db => notes.read(db, page)), note); await close(store, service);
    const [sources, native] = await nativeSources(), binding = sources.nativeNoteTrace;
    for (let index = 0; index < 2; index++) {store = await open(directory, {nativeNoteTrace: binding}); service = await AgentSessionService.fromAppStore(store); const recovered = await state(store, run); assert.deepEqual(recovered.slice(0, 3), ['needs_review', null, null]); await assertRetained(store, conversation, turn, true);
      await withDb(store, async db => {assert.deepEqual(await notes.read(db, page), note); assert.deepEqual(await tuple(db, SQL.owner[5], [page, operation]), [1n]);}); await close(store, service);
    }
    await native.shutdown();
  }
});
test('actual_package_startup_recovers_replayed_candidate_before_interrupt_and_reopens', actualPackage, async t => {
  for (const originalCause of [false, true]) {
    const directory = await temporaryDirectory(t), [run, conversation, turn] = await pendingCompletion(directory, originalCause), [sources, native] = await nativeSources(), binding = sources.nativeNoteTrace;
    let store = await open(directory, sources); assert.equal(store.paperAnalysisSource(), undefined); assert.ok(store.nativeNoteTrace()); await assertRetained(store, conversation, turn, true); assert.deepEqual((await state(store, run)).slice(0, 3), ['needs_review', null, null]);
    const original = await withDb(store, db => tuple(db, SQL.owner[6])); assert.equal(original[0], 'validating'); assert.equal(original[1], originalCause ? 'storage_error' : null); assert.equal(original[2], originalCause ? 'original local failure' : null); assert.deepEqual(original.slice(3), ['running', 1n]);
    let sessions = await AgentSessionService.fromAppStore(store); await close(store, sessions); store = await open(directory, {nativeNoteTrace: binding}); await assertRetained(store, conversation, turn, true); sessions = await AgentSessionService.fromAppStore(store); await close(store, sessions); await native.shutdown();
  }
});
test('actual_package_startup_interrupts_unrecoverable_attempt_without_replaying_model', actualPackage, async t => {
  const directory = await temporaryDirectory(t), [run, conversation, turn] = await pendingCompletion(directory, true), db = await openDatabase(path.join(directory, 'research-assistant.sqlite3'));
  try {await db.run(SQL.owner[7], ['c'.repeat(64)]); await db.run(SQL.owner[8], [conversation, turn]);} finally {await db.close();}
  const [sources, native] = await nativeSources(), store = await open(directory, sources);
  await withDb(store, async db => {assert.equal(await readTurnOutcome(db, conversation, turn), 'completed'); assert.deepEqual(await tuple(db, SQL.owner[9], [run]), ['failed', 'interrupted', 'failed', 'interrupted', 'interrupted', 0n]);
    assert.deepEqual(await tuple(db, SQL.owner[10]), ['interrupted']); assert.deepEqual(await tuple(db, SQL.owner[11]), [1n]); assert.deepEqual(await tuple(db, SQL.owner[12]), [1n]);});
  await store.sharedAgentConnection().shutdown(); await native.shutdown();
});
test('selected_missing_native_recovery_preserves_candidate_and_never_falls_back_to_static', async t => {
  const directory = await temporaryDirectory(t), [run] = await pendingCompletion(directory, true), packages = await temporaryDirectory(t), native = new LiteratureTraceService(new RuntimePluginCatalog(packages).withNativeWritingPreview(true));
  let failure: unknown; try {await AppStore.openWithPaths(paths(directory), AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...coreSources(), nativeNoteTrace: {service: native, packageKey: '0'.repeat(64)}}));} catch (cause) {failure = cause;}
  assert.ok(failure instanceof StorageError && failure.kind === 'NativeStartup', 'selected missing package must remain Native'); const error = failure.cause; assert.ok(error instanceof NativeHostError); assert.ok(error.code.length > 0); assert.equal(error.packageKey, '0'.repeat(64));
  const db = await openDatabase(path.join(directory, 'research-assistant.sqlite3')); try {assert.deepEqual(await tuple(db, SQL.owner[13], [run]), ['validating', 'storage_error', 0n]);} finally {await db.close();} await native.shutdown();
});
test('actual_package_startup_recovery_rolls_back_original_candidate_transaction_and_retries', actualPackage, async t => {
  const directory = await temporaryDirectory(t), [run, conversation, turn] = await pendingCompletion(directory, true); let db = await openDatabase(path.join(directory, 'research-assistant.sqlite3')); try {await db.exec(SQL.owner[14]);} finally {await db.close();}
  const [sources, native] = await nativeSources(), binding = sources.nativeNoteTrace;
  await assert.rejects(AppStore.openWithPaths(paths(directory), AppStorePorts.withEvents(new RuntimeEvents(() => {}), sources)), (cause: unknown) => cause instanceof StorageError && cause.kind === 'Database');
  db = await openDatabase(path.join(directory, 'research-assistant.sqlite3')); try {assert.deepEqual(await tuple(db, SQL.owner[15], [run]), ['validating', 'storage_error', 'overview_running', 'running', 0n]); assert.deepEqual(await tuple(db, SQL.owner[16]), [1n]); await db.exec(SQL.owner[17]);} finally {await db.close();}
  const store = await open(directory, {nativeNoteTrace: binding}); await assertRetained(store, conversation, turn, true); const sessions = await AgentSessionService.fromAppStore(store); await close(store, sessions); await native.shutdown();
});
