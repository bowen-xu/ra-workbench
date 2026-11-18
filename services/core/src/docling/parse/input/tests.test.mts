import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../../../storage/app-store.mts';
import { AppStorePorts } from '../../../storage/ports.mts';
import { sources } from '../../../app/core-sources.mts';
import type { PaperReadingSource } from '../../../ai/paper-reading-source.mts';
import { RuntimeEvents } from '../../../runtime-events.mts';
import { RuntimePluginCatalog } from '../../../runtime-plugins/index.mts';
import { LiteratureTraceService } from '../../../runtime-plugins/literature-trace/service.mts';
import { prepare } from '../input.mts';
import { getSettings } from '../../repository.mts';

async function fixture(source?: PaperReadingSource) {
  const root = await mkdtemp(join(tmpdir(), 'docling-path-')), packageRoot = join(root, 'packages'), selected = join(packageRoot, 'literature');
  await mkdir(join(selected, 'data'), { recursive: true });
  await writeFile(join(selected, 'host.mjs'), '#!/usr/bin/env node\nprocess.exit(59);\n');
  await writeFile(join(selected, 'manifest.json'), JSON.stringify({ formatVersion: 2, id: 'literature_library', version: '0.1.0', apiVersion: 1,
    dependencies: { required: [], optional: [] }, consumes: { required: [], optional: [] },
    provides: [{ id: 'literature.note-trace-decision', version: 1 }, { id: 'literature.attachments', version: 1 }],
    native: { protocolVersion: 2, os: process.platform, arch: process.arch, entry: 'host.mjs' } }));
  const original = new URL('../../../../../../../tests/fixtures/native-resources-v1/literature/attachment-content-path.v1.sql', import.meta.url);
  await copyFile(original, join(selected, 'data/attachment-content-path.v1.sql'));
  const catalog = new RuntimePluginCatalog(packageRoot).withNativeWritingPreview(true);
  const key = (await catalog.discover()).packages[0]?.packageKey; assert.ok(key);
  const store = (await AppStore.openWithPaths({ dataDirectory: join(root, 'store'), agentConfigurationDirectory: join(root, 'configuration') },
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), { ...sources(), ...(source === undefined ? {} : {paperReadingSource: source}) })))
    .withNativeNoteTrace({ service: new LiteratureTraceService(catalog), packageKey: key });
  const bytes = Buffer.from('%PDF-1.7\nSynthetic path-only fixture.\n'), hash = createHash('sha256').update(bytes).digest('hex');
  const object = join(store.contentDirectory(), 'synthetic.pdf'); await writeFile(object, bytes);
  const guard = await store.connection();
  try {
    await guard.raw.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Synthetic target','before','before'),('other','document','Synthetic other','before','before');");
    await guard.raw.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic.pdf','application/pdf',?2,'before')", [hash, bytes.length]);
    await guard.raw.run("insert into attachments(id,item_id,content_sha256,display_name,created_at) values('pdf','paper',?1,'中文 α.pdf','before')", [hash]);
  } finally { await guard.close(); }
  return { root, store, key, object, hash, packageFile: (name: string) => join(selected, name),
    async withDb<Value>(action: (db: Awaited<ReturnType<AppStore['connection']>>['raw']) => Promise<Value>) {
      const guard = await store.connection(); try { return await action(guard.raw); } finally { await guard.close(); }
    }, async close() { await rm(root, { recursive: true, force: true }); } };
}
test('native location needs only content path and returns owned input without writes', async t => {
  const f = await fixture(); t.after(() => f.close()); await assert.rejects(readFile(f.packageFile('data/attachment-rename.v1.sql')), { code: 'ENOENT' });
  const before = await f.withDb(db => db.get<{ changes: number }>('select total_changes() as changes'));
  const [settings, path, name, hash] = await prepare(f.store, 'paper', 'pdf');
  assert.equal(path, await realpath(f.object)); assert.equal(name, '中文 α.pdf'); assert.equal(hash, f.hash);
  assert.equal(settings.defaultPort, (await f.withDb(getSettings)).defaultPort);
  assert.equal((await f.withDb(db => db.get<{ changes: number }>('select total_changes() as changes')))?.changes, before?.changes);
  assert.deepEqual(await readFile(path), await readFile(f.object));
});
test('settings failure precedes native package admission', async t => {
  const f = await fixture(); t.after(() => f.close()); await f.withDb(db => db.exec('drop table docling_settings'));
  await rm(f.packageFile(''), { recursive: true }); await assert.rejects(prepare(f.store, 'paper', 'pdf'), { kind: 'Database' });
});
test('path failure precedes ownership and ownership keeps original error', async t => {
  const f = await fixture(); t.after(() => f.close()); const bytes = await readFile(f.object); await rm(f.object);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), /附件/); await writeFile(f.object, bytes);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), /附件不属于当前文献/);
});
test('native location rejects unsafe paths and missing records', async t => {
  const f = await fixture(); t.after(() => f.close());
  for (const path of ['../escape.pdf', '/absolute.pdf']) {
    await f.withDb(db => db.run('update content_objects set relative_path=?1', [path]));
    await assert.rejects(prepare(f.store, 'paper', 'pdf'), /附件存储路径不安全/);
  }
  await assert.rejects(prepare(f.store, 'paper', 'absent'), /找不到文献或附件/);
});
test('native path database error retains only available safe resource diagnostics', async t => {
  const f = await fixture(); t.after(() => f.close()); await f.withDb(db => db.exec('alter table content_objects rename to private_source_objects'));
  const cause = await prepare(f.store, 'paper', 'pdf').then(() => null, error => error); assert.equal(cause?.kind, 'Attachment'); const message = String(cause.message);
  for (const field of ['packageKey=', 'resourceId=literature.attachments.content-path', 'resourceVersion=1', 'dataCode=plugin_data_sql_failed', 'phase=', 'safeCause=', 'sqliteCode=', 'sqliteExtendedCode=']) assert.ok(message.includes(field));
  assert.ok(message.includes(f.key)); assert.ok(!message.includes(f.root));
  for (const privateValue of ['private_source_objects', 'select c.relative_path', 'requestId=', 'instanceId=']) assert.ok(!message.includes(privateValue));
});
test('selected package or resource failure is explicit without static fallback', async t => {
  for (const missingResource of [false, true]) {
    const f = await fixture(); t.after(() => f.close());
    await rm(f.packageFile(missingResource ? 'data/attachment-content-path.v1.sql' : ''), { recursive: !missingResource });
    const cause = await prepare(f.store, 'paper', 'pdf').then(() => null, error => error); assert.equal(cause?.kind, 'Attachment');
    const message = String(cause.message); assert.ok(message.includes('plugin_')); assert.ok(message.includes(f.key)); assert.ok(!message.includes('CAPABILITY_UNAVAILABLE'));
  }
});
