import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {test} from 'node:test';
import {fixture} from './attachment-pdf-execution-fixture.mts';
import {fullPlan} from './metadata-duplicate-fixture.mts';
import {AttachmentProgress, AttachmentFailure} from '../../src/runtime-plugins/literature-attachments/failure.mts';
import {ImportJobsProgress} from '../../src/runtime-plugins/literature-import-jobs/failure.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {OriginalSqlFailure} from '../../src/data-interface/original-sql-failure.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {StoredObjectReadError} from '../../src/content/stored-read.mts';
import {PdfObjectError} from '../../src/content/pdf-objects.mts';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import {execute, attach} from '../../src/runtime-plugins/literature-attachments/execute.mts';
import * as pdf from '../../src/runtime-plugins/literature-pdf-import/execute.mts';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import type {Connection} from '../../src/storage/connection.mts';

async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
const cause = () => new PluginDataError('synthetic_resource_failure', 'safe resource failure', 'e'.repeat(64), 'synthetic.resource', 1, 'write');
const remaining = async (f: Awaited<ReturnType<typeof fixture>>, id: string): Promise<unknown> => (await f.db.get("SELECT count(*) AS n FROM bibliographic_items WHERE id=?1", [id]))?.n;
const entry = (inputLabel: string, rawInput: string) => ({candidate: {path: 'synthetic.pdf', draft: fullPlan().plan.input.draft}, inputLabel, rawInput});

for (const original of [null, undefined, Symbol('unknown failure'), new Error('unknown failure')]) test(`typed failure adapters preserve unknown ${String(original)}`, () => {
  const p = new AttachmentProgress('original-phase'), jobs = new ImportJobsProgress('original-phase');
  for (const run of [() => p.data(original), () => p.stored(original), () => p.pdf(original), () => p.owner(original), () => jobs.data(original)]) {
    let caught = false; try {run();} catch (actual) {caught = true; assert.equal(actual, original);} assert.equal(caught, true);
  }
});

test('typed error mappings retain original categories and independent Native data diagnostics', () => {
  const p = new AttachmentProgress('original-phase'), data = cause(), failure = p.data(data); p.phase = 'later';
  assert.equal(failure.progress.phase, 'original-phase'); assert.equal(failure.data, data);
  const native = failure.native(); assert.notEqual(native.dataError, data); assert.equal(native.dataError?.code, data.code);
  data.safeCause = 'later'; assert.notEqual(native.dataError?.safeCause, data.safeCause);
  assert.equal(p.stored(new StoredObjectReadError({kind: 'missing_file'})).code, 'not_found');
  assert.equal(p.stored(new StoredObjectReadError({kind: 'unsafe_path'})).message, '附件存储路径不安全');
  assert.equal(p.pdf(new PdfObjectError('InvalidPdf', 'synthetic.pdf')).code, 'invalid_input');
  for (const kind of ['Unavailable', 'Pair', 'Log', 'Admission'] as const) assert.match(p.owner(new StorageError('DataInterface', '', new DataError(kind))).message, new RegExp(new DataError(kind).code));
  assert.equal(p.owner(new StorageError('QueryWorker')).code, 'db_query_worker_failed');
  assert.ok(p.owner(new StorageError('DataInterface', '', new DataError('Sql', '', new Error('synthetic sql')))).database);
});

test('actual content owner publishes, deduplicates per item, shares content and returns exact PDF bytes', async t => {
  const f = await fixture(t), first = await attach(f.db, f.store, f.attachments, 'item', f.filename);
  assert.equal(first.byteSize, BigInt(f.bytes.length)); assert.equal((await f.db.get('SELECT count(*) AS n FROM content_objects'))?.n, 1n);
  const duplicate = await rejected(() => attach(f.db, f.store, f.attachments, 'item', f.filename));
  assert.ok(duplicate instanceof AttachmentFailure); assert.equal(duplicate.code, 'attachment_duplicate');
  await attach(f.db, f.store, f.attachments, 'other', f.filename);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM attachments'))?.n, 2n);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM content_objects'))?.n, 1n);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM duplicate_candidates'))?.n, 1n);
  const result = await execute(f.store, f.attachments, {kind: 'read', attachmentId: first.id}, null);
  assert.ok(result.kind === 'bytes'); assert.deepEqual(result.value, f.bytes);
  using write = await f.store.contentWrite(); assert.equal(write.value, undefined);
});

test('reading state retains original real bits, nulls, bounded zoom and integer page', async t => {
  const f = await fixture(t), item = await attach(f.db, f.store, f.attachments, 'item', f.filename);
  const input = {itemId: 'item', attachmentId: item.id, pageIndex: -7, zoom: F64BitsV1.fromF64(0.01), viewStateJson: null};
  await execute(f.store, f.attachments, {kind: 'saveState', input}, {kind: 'saveReadingState', request: input, boundedZoom: F64BitsV1.fromF64(0.1)});
  const result = await execute(f.store, f.attachments, {kind: 'getState', itemId: 'item', attachmentId: item.id}, null);
  assert.deepEqual(result, {kind: 'state', value: {pageIndex: 0, zoom: 0.1, viewStateJson: null}});
});

test('exact attachment removal preserves a shared PDF and never removes the external source', async t => {
  const f = await fixture(t), first = await attach(f.db, f.store, f.attachments, 'item', f.filename);
  const second = await attach(f.db, f.store, f.attachments, 'other', f.filename);
  assert.deepEqual(await execute(f.store, f.attachments, {kind: 'remove', itemId: 'item', attachmentId: first.id}, null), {kind: 'removed', value: {fileStatus: 'retained', warning: null}});
  assert.equal((await f.db.get('SELECT count(*) AS n FROM attachments'))?.n, 1n);
  assert.deepEqual(await execute(f.store, f.attachments, {kind: 'remove', itemId: 'other', attachmentId: second.id}, null), {kind: 'removed', value: {fileStatus: 'deleted', warning: null}});
  assert.equal((await f.db.get('SELECT count(*) AS n FROM content_objects'))?.n, 0n); assert.deepEqual(await readFile(f.filename), f.bytes);
});

test('attachment removal settles its owners first: a protected parse run keeps the attachment, otherwise its rows follow it or detach', async t => {
  const f = await fixture(t), first = await attach(f.db, f.store, f.attachments, 'item', f.filename);
  await f.db.exec('CREATE TABLE fixture_context(parse_run_id TEXT REFERENCES docling_parse_runs(id) ON DELETE RESTRICT);');
  for (const sql of ["INSERT INTO docling_parse_runs VALUES('run','item',?1)", "INSERT INTO browser_capture_attachments VALUES('scope','session','external','item',?1)"]) await f.db.run(sql, [first.id]);
  await f.db.exec("INSERT INTO fixture_context VALUES('run')");
  await f.db.run("INSERT INTO source_anchors VALUES('anchor', ?1, 'item')", [first.id]); await f.db.exec("INSERT INTO ai_evidence_items VALUES('evidence','anchor')");
  const request = {kind: 'remove' as const, itemId: 'item', attachmentId: first.id};
  const refused = await rejected(() => execute(f.store, f.attachments, request, null));
  assert.ok(refused instanceof AttachmentFailure); assert.equal(refused.code, 'attachment_in_use'); assert.equal(refused.progress.phase, 'remove-delete'); assert.equal(refused.progress.sql, 'rolledBack');
  assert.equal((await f.db.get('SELECT count(*) AS n FROM docling_parse_runs'))?.n, 1n); assert.equal((await f.db.get('SELECT count(*) AS n FROM attachments'))?.n, 1n);
  assert.equal((await f.db.get('SELECT attachment_id FROM browser_capture_attachments'))?.attachment_id, first.id); assert.equal(f.db.inTransaction, false);
  await f.db.exec("DELETE FROM fixture_context WHERE parse_run_id='run'; DELETE FROM ai_evidence_items");
  assert.deepEqual(await execute(f.store, f.attachments, request, null), {kind: 'removed', value: {fileStatus: 'deleted', warning: null}});
  assert.equal((await f.db.get('SELECT count(*) AS n FROM docling_parse_runs'))?.n, 0n); assert.equal((await f.db.get('SELECT attachment_id FROM browser_capture_attachments'))?.attachment_id, null);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM browser_capture_attachments'))?.n, 1n); assert.equal(f.db.inTransaction, false);
});

for (const original of [undefined, Symbol('unknown data write')]) test(`PDF write preserves unknown ${String(original)} and requests recovery`, async t => {
  const f = await fixture(t); t.mock.method(f.pdf, 'write', async () => {throw original;});
  assert.equal(await rejected(() => pdf.markRunning(f.storage, 'job')), original); assert.equal(f.recoveries(), 1);
});

test('PDF create, pending order, record progress and finish execute actual fixed SQL', async t => {
  const f = await fixture(t), [job, rows, p] = await pdf.create(f.storage, [entry('first', 'one'), entry('second', 'two')]);
  assert.equal(p.headerCommitted, true); assert.equal(rows.header.rows.length, 1); const pending = await pdf.pending(f.storage, job);
  assert.deepEqual(pending.map(x => x.rawInput), ['one', 'two']); await pdf.markRunning(f.storage, job);
  const [first, second] = pending; assert.ok(first && second);
  await pdf.record(f.storage, first.id, {Ok: 'item'}, 0, p); await pdf.record(f.storage, second.id, {Err: 'safe failure'}, 1, p);
  assert.equal(p.completedResultUpdates, 2n); await pdf.finish(f.storage, job);
  assert.equal((await f.db.get('SELECT state FROM import_jobs WHERE id=?1', [job]))?.state, 'completed_with_errors');
  assert.equal((await f.db.get('SELECT completed_count FROM import_jobs WHERE id=?1', [job]))?.completed_count, 2n);
});

test('PDF header rolls back a real insert failure and retains safe progress', async t => {
  const f = await fixture(t); await f.db.exec("CREATE TRIGGER fail_result BEFORE INSERT ON import_results BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_HEADER'); END;");
  const error = await rejected(() => pdf.create(f.storage, [entry('first', 'one')])); assert.ok(error instanceof NativeHostError);
  assert.equal(error.importJobs?.outcome, 'rolledBack'); assert.equal(error.importJobs?.headerCommitted, false);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM import_jobs'))?.n, 0n); assert.equal(f.db.inTransaction, false);
  assert.equal(new TextDecoder().decode(NativeHostErrorSerde.encode(error)).includes('PRIVATE_SYNTHETIC_HEADER'), false);
});

test('PDF attachment failure deletes only the failed parent while an unknown exception never enters DELETE', async t => {
  const f = await fixture(t), p = pdf.progress('job', 'pdf-attach'); await writeFile(f.filename, 'not a PDF');
  const result = await pdf.attach(f.storage, 'item', f.filename, p); assert.ok('Err' in result);
  assert.equal((await remaining(f, 'item')), 0n);
  const original = Symbol('unknown attachment read'); t.mock.method(f.attachments, 'read', async () => {throw original;});
  assert.equal(await rejected(() => pdf.attach(f.storage, 'other', f.filename, p)), original);
  assert.equal((await remaining(f, 'other')), 1n); assert.equal(f.recoveries(), 1);
});

test('a failed import keeps its item while an owner still refers to it, and only what owners keep for the item goes with it', async t => {
  const f = await fixture(t), p = pdf.progress('job', 'pdf-attach'); await writeFile(f.filename, 'not a PDF');
  await f.db.exec("INSERT INTO fixture_dependents VALUES('item','ref'),('item','own'),('other','own')");
  const kept = await pdf.attach(f.storage, 'item', f.filename, p); assert.ok('Err' in kept); assert.match(kept.Err, /；条目仍被其他记录引用，未删除$/u);
  assert.equal((await remaining(f, 'item')), 1n);
  assert.equal((await f.db.get("SELECT count(*) AS n FROM fixture_dependents WHERE item_id='item'"))?.n, 2n); assert.equal(f.db.inTransaction, false);
  await f.db.exec("DELETE FROM fixture_dependents WHERE kind='ref'");
  const taken = await pdf.attach(f.storage, 'item', f.filename, p); assert.ok('Err' in taken); assert.equal(taken.Err.includes('未删除'), false);
  assert.equal((await remaining(f, 'item')), 0n);
  assert.deepEqual((await f.db.all("SELECT item_id, kind FROM fixture_dependents ORDER BY 1, 2")).map(row => [row.item_id, row.kind]), [['other', 'own']]);
  assert.equal(f.recoveries(), 0);
});

for (const [name, failure, settles] of [
  ['a typed owner failure without a SQL cause', cause(), 'throws'],
  ['an owner SQL failure', Object.assign(cause(), {originalSqlFailure: OriginalSqlFailure.capture(new Error('synthetic owner refusal'))}), 'result'],
  ['an unknown owner failure', Symbol('unknown owner'), 'propagates']] as const)
  test(`a failed import leaves its item and its owners' rows on ${name}`, async t => {
    const f = await fixture(t), p = pdf.progress('job', 'pdf-attach'); await writeFile(f.filename, 'not a PDF'); f.owner.failure = failure;
    await f.db.exec("INSERT INTO fixture_dependents VALUES('item','own')");
    const outcome = await pdf.attach(f.storage, 'item', f.filename, p).then(value => value, (cause: unknown) => cause);
    if (settles === 'result') {assert.ok(typeof outcome === 'object' && outcome !== null && 'Err' in outcome); assert.equal(outcome.Err, '文献数据库操作失败：synthetic owner refusal');}
    else if (settles === 'throws') {assert.ok(outcome instanceof NativeHostError); assert.equal(outcome.dataError, failure);}
    else assert.equal(outcome, failure);
    assert.equal((await remaining(f, 'item')), 1n);
    assert.equal((await f.db.get("SELECT count(*) AS n FROM fixture_dependents WHERE item_id='item'"))?.n, 1n);
    assert.equal(f.recoveries(), settles === 'propagates' ? 1 : 0);
  });

test('PDF save preserves an unknown original failure and leaves its earlier progress unchanged', async t => {
  const f = await fixture(t), p = pdf.progress('job', 'pdf-save'), original = Symbol('unknown save owner');
  t.mock.method(f.writes, 'packageKey', () => {throw original;});
  const save = fullPlan(); assert.ok(save.plan.save.kind === 'planned');
  assert.equal(await rejected(() => pdf.save(f.storage, save.plan.save, p)), original);
  assert.equal(p.lastSave, null); assert.equal(f.recoveries(), 1);
});

test('PDF failure attempts both typed writes and returns the first safe error', async t => {
  const f = await fixture(t), first = cause(), second = cause(), calls: string[] = [];
  t.mock.method(f.pdf, 'write', async (_db: Connection, key: string) => {calls.push(key); throw calls.length === 1 ? first : second;});
  const error = await rejected(() => pdf.fail(f.storage, 'job', NativeHostError.forProfile(NativeProfile.SourceTrace, 'synthetic', 'safe')));
  assert.ok(error instanceof NativeHostError); assert.equal(error.dataError, first); assert.deepEqual(calls, ['fail-job', 'fail-pending']);
});

for (const original of [null, undefined, Symbol('unknown fail write')]) test(`unknown PDF fail write ${String(original)} is not swallowed or followed by another write`, async t => {
  const f = await fixture(t), calls: string[] = []; t.mock.method(f.pdf, 'write', async (_db: Connection, key: string) => {calls.push(key); throw original;});
  assert.equal(await rejected(() => pdf.fail(f.storage, 'job', NativeHostError.forProfile(NativeProfile.SourceTrace, 'synthetic', 'safe'))), original);
  assert.deepEqual(calls, ['fail-job']); assert.equal(f.recoveries(), 1);
});

test('later PDF progress failure retains its earlier autocommit result and exact completed prefix', async t => {
  const f = await fixture(t), [job, , p] = await pdf.create(f.storage, [entry('first', 'one')]);
  const [pending] = await pdf.pending(f.storage, job); assert.ok(pending);
  await f.db.exec("CREATE TRIGGER fail_progress BEFORE UPDATE OF completed_count ON import_jobs BEGIN SELECT RAISE(ABORT,'PRIVATE_SYNTHETIC_PROGRESS'); END;");
  const error = await rejected(() => pdf.record(f.storage, pending.id, {Ok: 'item'}, 0, p)); assert.ok(error instanceof NativeHostError);
  assert.equal(error.importJobs?.phase, 'pdf-progress'); assert.equal(error.importJobs?.completedResultUpdates, 1n);
  assert.equal(error.importJobs?.outcome, 'statementFailed'); assert.equal(f.db.inTransaction, false);
  assert.equal((await f.db.get('SELECT state FROM import_results WHERE id=?1', [pending.id]))?.state, 'imported');
  assert.equal((await f.db.get('SELECT completed_count FROM import_jobs WHERE id=?1', [job]))?.completed_count, 0n);
  assert.equal(f.recoveries(), 0);
});

test('unknown PDF header exception preserves the open transaction and requests recovery without rollback', async t => {
  const f = await fixture(t), original = Symbol('unknown header write');
  t.mock.method(f.jobs, 'writeIn', async () => {throw original;});
  assert.equal(await rejected(() => pdf.create(f.storage, [entry('first', 'one')])), original);
  assert.equal(f.db.inTransaction, true); assert.ok(f.recoveries() >= 1);
  assert.equal((await f.db.get('SELECT count(*) AS n FROM import_jobs'))?.n, 1n);
});
