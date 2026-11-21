/** Original eight path/typed-row/ownership-order tests, complete original data. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {DoclingError} from '../../../../src/docling/error.mts';
import {prepare} from '../../../../src/docling/parse/input.mts';
import {getSettings} from '../../../../src/docling/repository.mts';
import {fixture} from './fixture.mts';

function invalidColumnType(error: unknown): boolean {
  // Original nested Database(InvalidColumnType(..)) variant. The current raw
  // typed-row binding is unfinished; do not weaken to an arbitrary SQL error.
  if (!(error instanceof DoclingError) || error.kind !== 'Database') return false;
  const cause = error.cause;
  return cause !== null && typeof cause === 'object' && 'kind' in cause && cause.kind === 'InvalidColumnType';
}

test('native_location_needs_only_content_path_and_returns_owned_input_without_writes', async t => {
  const f = await fixture(); t.after(() => f.close());
  await assert.rejects(stat(f.packageFile('data/attachment-rename.v1.sql')), {code: 'ENOENT'});
  const before = await f.withDb(db => db.get<{changes: bigint}>('select total_changes() as changes'));
  const [settings, path, name, hash] = await prepare(f.store, 'paper', 'pdf');
  assert.equal(path, await realpath(f.object));
  assert.equal(name, '中文 α.pdf'); assert.equal(hash, f.hash);
  assert.equal(settings.defaultPort, (await f.withDb(getSettings)).defaultPort);
  const db = await f.store.connection();
  try {
    assert.equal((await db.raw.get<{changes: bigint}>('select total_changes() as changes'))?.changes, before?.changes);
    // Original no-retained-transaction assertion. Driver binding is a gate,
    // never inferred from unchanged total_changes or from an empty query.
    assert.equal((!db.raw.inTransaction), true);
    assert.deepEqual(await readFile(path), await readFile(f.object));
  } finally {await db.close();}
});

test('settings_failure_precedes_native_package_admission', async t => {
  const f = await fixture(); t.after(() => f.close());
  await f.withDb(db => db.exec('drop table docling_settings'));
  await rm(f.packageFile(''), {recursive: true});
  await assert.rejects(prepare(f.store, 'paper', 'pdf'), error => error instanceof DoclingError && error.kind === 'Database');
});

test('path_failure_precedes_ownership_and_ownership_keeps_its_original_error', async t => {
  const f = await fixture(); t.after(() => f.close());
  const bytes = await readFile(f.object); await rm(f.object);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), error => error instanceof Error && error.message.includes('附件文件已不存在'));
  await writeFile(f.object, bytes);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), error => error instanceof DoclingError && error.kind === 'Attachment' && error.message === '无法读取 PDF 附件：附件不属于当前文献');
});

test('display_name_decode_precedes_the_original_ownership_comparison', async t => {
  const f = await fixture(); t.after(() => f.close());
  await f.withDb(db => db.run("update attachments set display_name=?1 where id='pdf'", [Buffer.from([0xff])]));
  await assert.rejects(prepare(f.store, 'other', 'pdf'), invalidColumnType);
});

test('ownership_rejection_precedes_the_original_content_hash_decode', async t => {
  const f = await fixture(); t.after(() => f.close());
  await copyFile(f.object, join(f.store.contentDirectory(), 'blob-hash.pdf'));
  await f.withDb(async db => {
    const blobHash = Buffer.alloc(64, 'a');
    await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'blob-hash.pdf','application/pdf',1,'before')", [blobHash]);
    await db.run("update attachments set content_sha256=?1 where id='pdf'", [blobHash]);
  });
  await assert.rejects(prepare(f.store, 'other', 'pdf'), error => error instanceof DoclingError && error.kind === 'Attachment' && error.message === '无法读取 PDF 附件：附件不属于当前文献');
  await assert.rejects(prepare(f.store, 'paper', 'pdf'), invalidColumnType);
});

test('native_location_rejects_unsafe_and_missing_paths', async t => {
  const f = await fixture(); t.after(() => f.close());
  for (const relative of ['../outside.pdf', '/outside.pdf']) {
    await f.withDb(db => db.run('update content_objects set relative_path=?1', [relative]));
    await assert.rejects(prepare(f.store, 'paper', 'pdf'), error => error instanceof Error && error.message.includes('附件存储路径不安全'));
  }
  await assert.rejects(prepare(f.store, 'paper', 'absent'), error => error instanceof Error && error.message.includes('找不到文献或附件'));
});

test('native_path_database_error_retains_only_available_safe_resource_diagnostics', async t => {
  const f = await fixture(); t.after(() => f.close());
  await f.withDb(db => db.exec('alter table content_objects rename to private_source_objects'));
  const error = await prepare(f.store, 'paper', 'pdf').then(() => assert.fail('expected the native attachment location failure'), error => error);
  assert.ok(error instanceof DoclingError && error.kind === 'Attachment');
  const message = error.message;
  for (const field of ['packageKey=', 'resourceId=literature.attachments.content-path', 'resourceVersion=1', 'dataCode=plugin_data_sql_failed', 'phase=', 'safeCause=', 'sqliteCode=', 'sqliteExtendedCode=']) assert.ok(message.includes(field), `missing ${field}: ${message}`);
  assert.ok(message.includes(f.key)); assert.ok(!message.includes(f.data));
  for (const privateValue of ['private_source_objects', 'select c.relative_path', 'requestId=', 'instanceId=']) assert.ok(!message.includes(privateValue), `unexpected ${privateValue}`);
});

test('selected_package_or_resource_failure_is_explicit_without_static_fallback', async t => {
  for (const missingResource of [false, true]) {
    const f = await fixture(); t.after(() => f.close());
    if (missingResource) await rm(f.packageFile('data/attachment-content-path.v1.sql'));
    else await rm(f.packageFile(''), {recursive: true});
    const error = await prepare(f.store, 'paper', 'pdf').then(() => assert.fail('expected selected package/resource failure'), error => error);
    assert.ok(error instanceof DoclingError && error.kind === 'Attachment');
    assert.ok(error.message.includes('plugin_')); assert.ok(error.message.includes(f.key));
    assert.ok(!error.message.includes('CAPABILITY_UNAVAILABLE'));
  }
});
