import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import { AppStore } from '../../../storage/app-store.mts';
import { migrate } from '../../../storage/testing-migrations.mts';
import { ContextSourceProviders } from '../../../agent/context-session/source-providers.mts';
import { prepare } from '../input.mts';
import { getSettings } from '../../repository.mts';

async function fixture(options: { withProvider?: boolean; failProvider?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docling-path-'));
  const content = join(root, 'objects'); await mkdir(content);
  const db = await sqlite3.open(':memory:'); await migrate(db);
  const baseStore = await AppStore.forTest(db, content);
  const bytes = Buffer.from('%PDF-1.7\nSynthetic path-only fixture.\n'), hash = createHash('sha256').update(bytes).digest('hex');
  const object = join(baseStore.contentDirectory(), 'synthetic.pdf'); await writeFile(object, bytes);
  await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic.pdf','application/pdf',?2,'before')", [hash, bytes.length]);
  const records = new Map<string, { ownerId: string; displayName: string; contentSha256: string }>([
    ['pdf', { ownerId: 'item-1', displayName: '中文 α.pdf', contentSha256: hash }],
  ]);
  const providers = options.withProvider === false ? undefined : ContextSourceProviders.new(
    [{
      pluginId: 'sample_plugin',
      packageKey: 'a'.repeat(64),
      contextSources: [{ kind: 'note', descriptor: 'describe_attachment', descriptorCapability: 'sample.read' }],
    }],
    async read => {
      if (options.failProvider) throw new Error('provider unavailable');
      const payload = read.question as { kind: string; memberId: string };
      const record = records.get(payload.memberId) ?? null;
      return {
        kind: payload.kind,
        memberId: payload.memberId,
        record: record === null ? null : { memberId: payload.memberId, ...record },
      };
    },
  ).providers ?? undefined;
  const store = baseStore.withContextSourceProviders(providers);
  return {
    root, db, store, object, hash, records,
    async withDb<Value>(action: (conn: Awaited<ReturnType<AppStore['connection']>>['raw']) => Promise<Value>) {
      const conn = await store.connection(); try { return await action(conn.raw); } finally { await conn.close(); }
    },
    async close() { await db.close(); await rm(root, { recursive: true, force: true }); },
  };
}

test('provided attachment descriptor returns owned input without writes', async t => {
  const f = await fixture(); t.after(() => f.close());
  const before = await f.withDb(db => db.get<{ changes: number }>('select total_changes() as changes'));
  const [settings, path, name, hash] = await prepare(f.store, 'item-1', 'pdf');
  assert.equal(path, await realpath(f.object)); assert.equal(name, '中文 α.pdf'); assert.equal(hash, f.hash);
  assert.equal(settings.defaultPort, (await f.withDb(getSettings)).defaultPort);
  assert.equal((await f.withDb(db => db.get<{ changes: number }>('select total_changes() as changes')))?.changes, before?.changes);
  assert.deepEqual(await readFile(path), await readFile(f.object));
});

test('settings failure precedes descriptor provider lookup', async t => {
  const f = await fixture({ failProvider: true }); t.after(() => f.close());
  await f.withDb(db => db.exec('drop table docling_settings'));
  await assert.rejects(prepare(f.store, 'item-1', 'pdf'), { kind: 'Database' });
});

test('path failure precedes ownership and ownership keeps original error', async t => {
  const f = await fixture(); t.after(() => f.close());
  const bytes = await readFile(f.object); await rm(f.object);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), /附件/);
  await writeFile(f.object, bytes);
  await assert.rejects(prepare(f.store, 'other', 'pdf'), /附件不属于当前资源/);
});

test('rejects unsafe paths and missing records', async t => {
  const f = await fixture(); t.after(() => f.close());
  for (const path of ['../escape.pdf', '/absolute.pdf']) {
    await f.withDb(db => db.run('update content_objects set relative_path=?1', [path]));
    await assert.rejects(prepare(f.store, 'item-1', 'pdf'), /附件存储路径不安全/);
  }
  await assert.rejects(prepare(f.store, 'item-1', 'absent'), /找不到来源或附件/);
});

test('missing descriptor provider fails explicitly with capability unavailable', async t => {
  const f = await fixture({ withProvider: false }); t.after(() => f.close());
  await assert.rejects(prepare(f.store, 'item-1', 'pdf'), /CAPABILITY_UNAVAILABLE: source\.attachment_descriptor/);
});
