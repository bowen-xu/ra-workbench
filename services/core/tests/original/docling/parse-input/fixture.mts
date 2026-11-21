/** Complete original parse/input/tests.rs::Fixture. No Native handshake runs. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {openNoteProjectionRuntime} from '../../../../src/notes/catalog/node-runtime.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../../src/storage/ports.mts';
import {sources} from '../../../../src/app/core-sources.mts';
import type {PaperReadingSource} from '../../../../src/ai/paper-reading-source.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export async function fixture(source: PaperReadingSource | null = null) {
  await using cleanup = new AsyncDisposableStack();
  const data = await mkdtemp(join(tmpdir(), 'docling-input-data-original-'));
  cleanup.defer(() => rm(data, {recursive: true, force: true}));
  const packageRoot = await mkdtemp(join(tmpdir(), 'docling-input-package-original-'));
  cleanup.defer(() => rm(packageRoot, {recursive: true, force: true}));
  const selected = join(packageRoot, 'literature');
  await mkdir(join(selected, 'data'), {recursive: true});
  // Exact original failing host bytes. Location must be a Core fixed SQL read.
  await writeFile(join(selected, 'host'), Buffer.from('#!/bin/sh\nexit 59\n'));
  const os = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  await writeFile(join(selected, 'manifest.json'), encodeJsonValue({formatVersion: 2n, id: 'literature_library', version: '0.1.0', apiVersion: 1n,
    dependencies: {required: [], optional: []}, consumes: {required: [], optional: []},
    provides: [{id: 'literature.note-trace-decision', version: 1n}, {id: 'literature.attachments', version: 1n}],
    native: {protocolVersion: 2n, os, arch, entry: 'host'}}));
  const original = join(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/attachment-content-path.v1.sql');
  await copyFile(original, join(selected, 'data/attachment-content-path.v1.sql'));
  const catalog = new RuntimePluginCatalog(packageRoot).withNativeWritingPreview(true);
  const key = (await catalog.discover()).packages[0]?.packageKey; assert.ok(key);
  const runtime = await openNoteProjectionRuntime(); cleanup.defer(async () => {runtime.close();});
  const service = new LiteratureTraceService(catalog); cleanup.defer(() => service.shutdown());
  const store = (await AppStore.openWithPaths({dataDirectory: join(data, 'store'), agentConfigurationDirectory: join(data, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, ...(source === null ? {} : {paperReadingSource: source})})))
    .withNativeNoteTrace({service, packageKey: key});
  cleanup.defer(() => store.sharedAgentConnection().close());
  const bytes = Buffer.from('%PDF-1.7\nSynthetic path-only fixture.\n');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const object = join(store.contentDirectory(), 'synthetic.pdf'); await writeFile(object, bytes);
  const db = await store.connection();
  try {
    await db.raw.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Synthetic target','before','before'),('other','document','Synthetic other','before','before');");
    await db.raw.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic.pdf','application/pdf',?2,'before')", [hash, BigInt(bytes.length)]);
    await db.raw.run("insert into attachments(id,item_id,content_sha256,display_name,created_at) values('pdf','paper',?1,'中文 α.pdf','before')", [hash]);
  } finally {await db.close();}
  const lifetime = cleanup.move();
  return {data, packageRoot, store, key, object, hash, packageFile: (name: string) => join(selected, name),
    async withDb<Value>(operation: (db: Awaited<ReturnType<AppStore['connection']>>['raw']) => Promise<Value>): Promise<Value> {
      const db = await store.connection(); try {return await operation(db.raw);} finally {await db.close();}
    }, async close() {await lifetime.disposeAsync();}};
}
