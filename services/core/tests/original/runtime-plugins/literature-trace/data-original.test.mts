/** All eleven original literature_trace/data/tests.rs cases, including original 64 MiB+NUL body. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ORIGINAL_MARK_SENT, type TraceRejection} from '@research-assistant/workbench-backend-sdk/retrieval-trace';
import {PluginDataError} from '../../../../src/data-interface/plugin-resources.mts';
import {TraceDataError, consumePreparedTraceIn} from '../../../../src/runtime-plugins/literature-trace/data.mts';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import {DatabaseFixture, PackageFixture, resourceDirectory, hash, READ_HASH, EXPIRE_HASH, MARK_HASH, TRACE_ID, QUERY, FUTURE, PAST, ready, immediate, status, coreNote, onConnection, integer} from './data-original-fixture.mts';
import {dataSql as SQL} from './foundations-original-resources.mts';

async function failure(action: () => Promise<unknown>): Promise<TraceDataError> {try {await action();} catch (cause) {assert.ok(cause instanceof TraceDataError); return cause;} assert.fail('original trace operation unexpectedly succeeded');}
function dataError(error: TraceDataError): PluginDataError {assert.equal(error.kind, 'Data'); assert.ok(error.original instanceof PluginDataError); return error.original;}

test('fixed_package_resources_keep_original_hashes_without_added_newline', async t => {
  for (const [name, expected] of [['read', READ_HASH], ['expire', EXPIRE_HASH], ['mark-sent', MARK_HASH]]) {
    const bytes = await fs.readFile(path.join(resourceDirectory(), `trace-${name}.v1.sql`));
    assert.equal(bytes.at(-1) === 10, false); assert.equal(hash(new TextDecoder('utf-8', {fatal: true}).decode(bytes)), expected);
  }
  const package_ = await PackageFixture.create(t), resources = await package_.resources();
  assert.equal(resources.read.packageKey(), resources.expire.packageKey()); assert.equal(resources.read.packageKey(), resources.markSent.packageKey());
});

test('original_page_source_and_mark_share_callers_commit_and_survive_reopen', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Synthetic retained context', FUTURE);
  const package_ = await PackageFixture.create(t); let pageId: string;
  {const tx = await immediate(fixture.db); try {pageId = await coreNote(tx.raw, 'Source page'); await tx.commit();} finally {await tx[Symbol.asyncDispose]();}}
  const prepared = await fixture.capture(package_, pageId), snapshot = prepared.noteInput(), input = {...snapshot, row: snapshot.row === null ? null : {...snapshot.row}};
  assert.equal(input.query, QUERY); assert.ok(input.row); assert.equal(input.row.paperId, null);
  // Mutating an exported clone cannot replace Core's captured read or text.
  input.query = 'host-side clone mutation'; input.row.contextText = 'host-side clone mutation';
  const tx = await immediate(fixture.db);
  try {
    const source = await consumePreparedTraceIn(tx.raw, prepared, ready());
    assert.equal(source.kind, 'retrieval'); assert.equal(source.sourceId, `retrieval:${TRACE_ID}`); assert.equal(source.resourceId, pageId); assert.equal(source.revision, `trace:${TRACE_ID}`); assert.equal(source.text, 'Synthetic retained context');
    assert.ok(source.anchor); assert.deepEqual(decodeJsonValue(Buffer.from(source.anchor)), {pageId, traceId: TRACE_ID, query: QUERY}); assert.equal(await status(tx.raw), 'sent');
    const observer = await openDatabase(path.join(fixture.directory.path, 'fixture.sqlite3'));
    try {assert.equal(await status(observer), 'previewed');} finally {await observer.close();}
    await tx.commit();
  } finally {await tx[Symbol.asyncDispose]();}
  await fixture.reopen(); assert.equal(await fixture.status(), 'sent');
});

test('sent_expiry_deleted_row_and_absence_phantom_change_the_full_readset', async t => {
  for (const change of ['sent', 'expired', 'deleted', 'inserted']) {
    const fixture = await DatabaseFixture.create(t); if (change !== 'inserted') await fixture.insertTrace('Original synthetic context', FUTURE);
    const prepared = await fixture.capture(await PackageFixture.create(t), 'page');
    if (change === 'inserted') {assert.equal(prepared.noteInput().row, null); await fixture.insertTrace('A previously absent trace', FUTURE);}
    else await onConnection(fixture.db, db => db.run(change === 'sent' ? SQL[0] : change === 'expired' ? SQL[1] : SQL[2], change === 'expired' ? [TRACE_ID, PAST] : [TRACE_ID]));
    const tx = await immediate(fixture.db);
    try {const error = dataError(await failure(() => consumePreparedTraceIn(tx.raw, prepared, ready()))); assert.equal(error.code, 'plugin_data_snapshot_changed', change); assert.equal(error.phase, 'recheck'); await tx.rollback();}
    finally {await tx[Symbol.asyncDispose]();}
  }
});

test('changed_snapshot_wins_over_a_stale_host_domain_rejection', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Original synthetic context', PAST);
  const prepared = await fixture.capture(await PackageFixture.create(t), 'page'), tx = await immediate(fixture.db);
  try {await tx.raw.run(SQL[3], [TRACE_ID]); const error = dataError(await failure(() => consumePreparedTraceIn(tx.raw, prepared, {status: 'rejected', reason: 'expired'}))); assert.equal(error.code, 'plugin_data_snapshot_changed'); await tx.rollback();}
  finally {await tx[Symbol.asyncDispose]();}
  assert.equal(await fixture.status(), 'previewed');
});

test('failure_in_the_original_core_writer_rolls_back_mark_sent_on_reopen', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Atomic synthetic context', FUTURE); await onConnection(fixture.db, db => db.exec(SQL[4]));
  const prepared = await fixture.capture(await PackageFixture.create(t), 'page'), tx = await immediate(fixture.db);
  try {await consumePreparedTraceIn(tx.raw, prepared, ready()); assert.equal(await status(tx.raw), 'sent'); await assert.rejects(coreNote(tx.raw, 'Must roll back')); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
  await fixture.reopen(); assert.equal(await fixture.status(), 'previewed'); assert.equal(await onConnection(fixture.db, db => integer(db, SQL[5])), 0n);
});

test('expire_sql_failure_precedes_expired_and_diagnostics_do_not_echo_private_values', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('private-synthetic-context', PAST); await onConnection(fixture.db, db => db.exec(SQL[6]));
  const prepared = await fixture.capture(await PackageFixture.create(t), 'page'), tx = await immediate(fixture.db);
  try {
    const error = dataError(await failure(() => consumePreparedTraceIn(tx.raw, prepared, {status: 'rejected', reason: 'expired'})));
    assert.equal(error.code, 'plugin_data_sql_failed'); assert.equal(error.sqliteExtendedCode, 1811); assert.equal(error.resourceId, 'literature.retrieval.trace-expire');
    const safe = JSON.stringify(error); for (const privateValue of [TRACE_ID, QUERY, 'private-synthetic-context', 'private-expire-cause']) {assert.equal(safe.includes(privateValue), false); assert.equal(String(error).includes(privateValue), false);}
    await tx.rollback();
  } finally {await tx[Symbol.asyncDispose]();}
});

test('expired_keeps_original_update_then_error_even_when_update_affects_zero_rows', async t => {
  for (const ignoreUpdate of [false, true]) {
    const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Expired synthetic context', PAST); if (ignoreUpdate) await onConnection(fixture.db, db => db.exec(SQL[7]));
    const prepared = await fixture.capture(await PackageFixture.create(t), 'page'), tx = await immediate(fixture.db);
    try {const error = await failure(() => consumePreparedTraceIn(tx.raw, prepared, {status: 'rejected', reason: 'expired'})); assert.equal(error.kind, 'Rejected'); assert.equal(error.original, 'expired'); assert.equal(await status(tx.raw), ignoreUpdate ? 'previewed' : 'expired'); await tx.rollback();}
    finally {await tx[Symbol.asyncDispose]();}
    assert.equal(await (await fixture.reopen()).status(), 'previewed');
  }
});

test('core_source_factory_runs_before_mark_sent', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Synthetic context', FUTURE); await onConnection(fixture.db, db => db.exec(SQL[8]));
  const prepared = await fixture.capture(await PackageFixture.create(t), ' '), tx = await immediate(fixture.db);
  try {assert.equal((await failure(() => consumePreparedTraceIn(tx.raw, prepared, ready()))).kind, 'InvalidSource'); assert.equal(await status(tx.raw), 'previewed'); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
});

test('non_expired_domain_rejections_are_preserved_without_writes', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Synthetic context', FUTURE); const prepared = await fixture.capture(await PackageFixture.create(t), 'page');
  for (const reason of ['not_found', 'query_mismatch', 'already_consumed', 'context_hash_mismatch'] satisfies TraceRejection[]) {
    const tx = await immediate(fixture.db); try {const error = await failure(() => consumePreparedTraceIn(tx.raw, prepared, {status: 'rejected', reason})); assert.equal(error.kind, 'Rejected'); assert.equal(error.original, reason); assert.equal(await status(tx.raw), 'previewed'); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
  }
});

test('ready_postcondition_cannot_be_changed_and_mark_zero_keeps_already_consumed', async t => {
  const fixture = await DatabaseFixture.create(t); await fixture.insertTrace('Synthetic context', FUTURE); const prepared = await fixture.capture(await PackageFixture.create(t), 'page');
  for (const markSent of [{...ORIGINAL_MARK_SENT, expectedRows: 0n}, {...ORIGINAL_MARK_SENT, onMismatch: 'expired' as const}]) {
    const tx = await immediate(fixture.db); try {assert.equal((await failure(() => consumePreparedTraceIn(tx.raw, prepared, {status: 'ready', markSent}))).kind, 'InvalidDecision'); assert.equal(await status(tx.raw), 'previewed'); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
  }
  await onConnection(fixture.db, db => db.exec(SQL[9])); const tx = await immediate(fixture.db);
  try {const error = await failure(() => consumePreparedTraceIn(tx.raw, prepared, ready())); assert.equal(error.kind, 'Rejected'); assert.equal(error.original, 'already_consumed'); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
});

test('original_large_nul_body_is_owned_complete_and_not_rejected_by_a_new_body_limit', async t => {
  const fixture = await DatabaseFixture.create(t), body = 'prefix\0' + 'x'.repeat(64 * 1024 * 1024); await fixture.insertTrace(body, FUTURE);
  const prepared = await fixture.capture(await PackageFixture.create(t), 'page');
  {const snapshot = prepared.noteInput(); assert.ok(snapshot.row); assert.equal(snapshot.row.contextText, body); assert.ok(Buffer.byteLength(snapshot.row.contextText) > 64 * 1024 * 1024);}
  const tx = await immediate(fixture.db); try {const source = await consumePreparedTraceIn(tx.raw, prepared, ready()); assert.equal(source.text, body); assert.equal(await status(tx.raw), 'sent'); await tx.rollback();} finally {await tx[Symbol.asyncDispose]();}
});
