import {observeSql} from '../../../../src/storage/sql-authorizer.mts';
/** Original files/catalog_preparation/publication/tests.rs all three deferred-failure-order cases. */
import test from 'node:test'; import assert from 'node:assert/strict'; import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {accept} from '../../../../src/runtime-plugins/native/package.mts';
import {Operation} from '../../../../src/runtime-plugins/writing-projects/files/catalog-preparation.mts';
import {Resources} from '../../../../src/runtime-plugins/writing-projects/files/catalog-preparation/resources.mts';
import {publish} from '../../../../src/runtime-plugins/writing-projects/files/catalog-preparation/publication.mts';
import {failure as nativeFailure} from '../../../../src/runtime-plugins/writing-projects/index.mts';
import type {PendingFile} from '@research-assistant/workbench-backend-sdk/writing-catalog';
import type {OutcomeState} from '../../../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {ORIGINAL_PACKAGE_REQUIREMENT, directory, packages, join, NativePreviewService, v4, sql, scalar, failure} from './foundation-original-fixture.mts';
async function fixture(t: import('node:test').TestContext): Promise<{operation: Operation; file: PendingFile}> {
  const {catalog, key} = await packages(), package_ = await accept(catalog, key, NativeProfile.WritingProjects), resources = await Resources.load(catalog, package_), root = await directory(t), db = await openDatabase(join(root, 'synthetic.sqlite3')); await migrate(db); await db.run(sql('publication', 0), []);
  const id = v4(), hash = 'a'.repeat(64); await db.run(sql('publication', 1), [id]); await db.run(sql('publication', 2), [id, hash]); const file: PendingFile = {manuscriptId: id, path: 'note.ranote', hash}, store = await AppStore.forTest(db, join(root, 'objects')), service = new NativePreviewService(catalog);
  const operation = new Operation(store, service, resources, key); t.after(async () => {await service.shutdown(); if (db.open) await db.close();}); return {operation, file};
}
test('changed_registration_skips_even_a_deferred_native_failure', {skip: ORIGINAL_PACKAGE_REQUIREMENT}, async t => {
  const {operation, file} = await fixture(t); {const guard = await operation.store.connection(); try {await guard.raw.run(sql('publication', 3), [file.manuscriptId]);} finally {await guard[Symbol.asyncDispose]();}}
  const outcome: OutcomeState = {value: {status: 'notStarted'}}, candidate = {ok: false as const, error: nativeFailure('plugin_host_read_failed', 'synthetic deferred failure', operation.key)};
  assert.equal(await publish(operation, file, candidate, outcome), false); assert.deepEqual(outcome.value, {status: 'notStarted'}); const guard = await operation.store.connection(); try {assert.equal(guard.raw.inTransaction, false);} finally {await guard[Symbol.asyncDispose]();}
});
test('matching_registration_consumes_the_original_deferred_native_failure', {skip: ORIGINAL_PACKAGE_REQUIREMENT}, async t => {
  const {operation, file} = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}}, candidate = {ok: false as const, error: nativeFailure('plugin_host_read_failed', 'synthetic deferred failure', operation.key)};
  const error = await failure(() => publish(operation, file, candidate, outcome)); assert.equal(error.code, 'plugin_host_read_failed'); assert.deepEqual(outcome.value, {status: 'notStarted'}); const guard = await operation.store.connection(); try {assert.equal(guard.raw.inTransaction, false); assert.equal(await scalar(guard.raw, sql('publication', 4)), 'pending');} finally {await guard[Symbol.asyncDispose]();}
});
test('pending_hash_read_failure_precedes_the_deferred_native_failure', {skip: ORIGINAL_PACKAGE_REQUIREMENT}, async t => {
  const {operation, file} = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}}; {const guard = await operation.store.connection(); try {await observeSql(guard.raw, [{decision: 'deny', action: sqlite3.READ, argument1: 'writing_note_catalog'}]);} finally {await guard[Symbol.asyncDispose]();}}
  const candidate = {ok: false as const, error: nativeFailure('plugin_host_read_failed', 'synthetic deferred failure', operation.key)}, error = await failure(() => publish(operation, file, candidate, outcome)); assert.equal(error.code, 'storage_error'); assert.equal(error.dataError!.resourceId, 'writing.projects.note-prepare-current'); assert.deepEqual(outcome.value, {status: 'notStarted'}); const guard = await operation.store.connection(); try {assert.equal(guard.raw.inTransaction, false);} finally {await guard[Symbol.asyncDispose]();}
});
