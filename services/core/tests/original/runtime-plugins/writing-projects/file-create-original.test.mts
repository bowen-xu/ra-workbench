/** Original tests/file_create.rs full two cases and original independent bibliography-lock timing. */
import test from 'node:test'; import assert from 'node:assert/strict';
import {deadline, waitOwned} from '../../../../src/runtime-plugins/native/owned-task.mts';
import type {SaveFileRequest} from '@research-assistant/workbench-backend-sdk/writing-project';
import {Fixture, ORIGINAL_PACKAGE_REQUIREMENT, withDb, scalar, count, failure, fs, join} from './foundation-original-fixture.mts';
import {store, seed, journal, request, note, read, sql, type AppStore} from './files-session-original-fixture.mts';
function create(fixture: Fixture, owner: AppStore, request: SaveFileRequest) {return read(fixture, owner, request.manuscriptId, {kind: 'Create', request});}
test('actual_package_creates_note_and_rejects_overwrite_without_recovering_unrelated_pending_writes', {skip: ORIGINAL_PACKAGE_REQUIREMENT}, async t => {
  const f = await Fixture.create(t), owner = await store(f), previous = await seed(owner, f.active, 'main.tex', 'old'); await journal(f, [{path: 'main.tex', previous, content: 'pending'}]);
  let signalReady!: () => void, release!: () => void; const ready = new Promise<void>(resolve => {signalReady = resolve;}), held = new Promise<void>(resolve => {release = resolve;});
  const lockOwner = (async () => {const guard = await owner.bibliographyIo(); try {signalReady(); await held;} finally {guard.release();}})(); await ready;
  const content = note('created-note', 'created text'); const result = await deadline(30_000, signal => waitOwned(create(f, owner, request(` ${f.active} `, ' notes/创建.ranote ', content, null)), signal)); assert.equal(result.kind, 'Read'); if (result.kind !== 'Read') assert.fail('created'); assert.equal(result.file.relativePath, ' notes/创建.ranote '); assert.equal(result.file.content, content);
  const conflict = await failure(() => create(f, owner, request(f.active, 'notes/创建.ranote', 'overwrite', null))); assert.equal(conflict.code, 'file_conflict'); assert.deepEqual(conflict.saveOutcome, {status: 'notStarted'}); assert.equal((await owner.manuscriptFiles(f.active).read('notes/创建.ranote'))[0], content); assert.equal((await owner.manuscriptFiles(f.active).read('main.tex'))[0], 'old');
  await withDb(f, async db => {assert.equal(await count(db, sql('file_create', 0)), 1n); assert.equal(await scalar(db, sql('file_create', 1), [f.active]), 'ready');}); release(); await lockOwner; await f.service.shutdown(); await f.closeDatabase();
});
test('actual_package_creation_index_failure_keeps_created_bytes_and_original_io_context', {skip: ORIGINAL_PACKAGE_REQUIREMENT}, async t => {
  const f = await Fixture.create(t), owner = await store(f); await withDb(f, db => db.exec(sql('file_create', 2))); const error = await failure(() => create(f, owner, request(f.active, 'new.tex', 'created', null))); assert.equal(error.code, 'storage_error'); assert.deepEqual(error.saveOutcome, {status: 'unknown'}); assert.equal(error.dataError!.resourceId, 'writing.projects.file-upsert'); assert.equal(error.message.includes('PRIVATE_CREATE_FILE'), false); assert.equal((await owner.manuscriptFiles(f.active).read('new.tex'))[0], 'created');
  await withDb(f, async db => {assert.equal(await count(db, sql('file_create', 3), [f.active]), 0n); await db.exec(sql('file_create', 4));}); const source = join(owner.manuscriptDirectory(), f.active, 'source'); await fs.writeFile(join(source, 'blocked'), 'regular file'); const io = await failure(() => create(f, owner, request(f.active, 'blocked/new.tex', 'x', null))); assert.equal(io.code, 'storage_error'); assert.ok(io.message.startsWith('稿件文件操作失败：')); assert.ok(io.instanceId !== null && io.requestId !== null); await f.service.shutdown(); await f.closeDatabase();
});
