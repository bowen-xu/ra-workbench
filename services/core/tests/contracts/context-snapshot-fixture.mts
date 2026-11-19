import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {SnapshotProjectionV1, PaperContextItem} from '@research-assistant/workbench-backend-sdk/paper-context';
import {PaperContextResources} from '../../src/runtime-plugins/literature-context.mts';
import type {Connection} from '../../src/storage/connection.mts';

export const key = 'synthetic-package', paper = 'synthetic-paper', hash = 'b'.repeat(64), snapshot = `paper-context-${hash}`;
export async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint');
  t.after(async () => {if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();});
  await db.exec(`pragma foreign_keys=on;
    create table paper_context_snapshots(id text primary key,paper_id text,context_hash text unique,context_schema_version integer,created_at text);
    create table paper_context_attachments(snapshot_id text references paper_context_snapshots(id),ordinal integer,attachment_id text,content_sha256 text,parse_run_id text);
    create table paper_context_items(snapshot_id text references paper_context_snapshots(id),context_item_id text,attachment_id text,content_sha256 text,parse_run_id text,raw_ref text,item_kind text,label text,page_index integer,regions_json text,charspan_json text,source_text_hash text,text_content text,table_json text,image_content_sha256 text,created_at text);
    create table ai_runs(context_snapshot_id text);
    create table agent_paper_submission_scopes(paper_context_snapshot_id text);
    create table paper_analysis_workflows(context_snapshot_id text);
    create table agent_paper_analysis_bindings(context_snapshot_id text);
    create table structured_resource_field_sources(source_snapshot_id text);
    create table structured_resource_drafts(source_snapshot_id text);
    create table agent_text_read_scopes(snapshot_json text);
  `);
  const manifest = {id: 'literature_library'}, loaded: string[] = [];
  const catalog = {async resource(packageKey: string, path: string) {
    assert.equal(packageKey, key); loaded.push(path);
    if (path === 'manifest.json') return {bytes: Buffer.from(JSON.stringify(manifest))};
    assert.match(path, /^data\/(?:paper-context|reading-evidence)-[a-z-]+\.v1\.sql$/);
    return {bytes: await readFile(new URL(`../../../../tests/fixtures/native-resources-v1/literature/${path.slice(5)}`, import.meta.url))};
  }};
  const value: unknown = await Reflect.apply(PaperContextResources.load, PaperContextResources, [catalog, {packageKey: key, manifest}]);
  assert.ok(value instanceof PaperContextResources); const owner = value;
  const item: PaperContextItem = {id: 'item', attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', rawRef: '#/texts/0', kind: 'text', label: null,
    pageIndex: 0, regions: [{pageIndex: 0, rect: {x: 0.1, y: 0.2, width: 0.3, height: 0.4}}], charspan: [0, 2], sourceTextHash: 'c'.repeat(64), text: 'Ω', tableJson: null, imageContentSha256: null};
  const projection: SnapshotProjectionV1 = {contextSchemaVersion: 1n, contextHash: hash, snapshotId: snapshot,
    attachments: [{attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', ordinal: 0n}],
    items: [item, {...item, id: 'json-null', tableJson: {some: null}}, {...item, id: 'table', tableJson: {some: {'2': 2n, '10': 9007199254740993n}}}]};
  const capture = () => owner.captureSnapshot(db, projection);
  const publish = async (digest: string | null = null) => owner.applySnapshot(db, paper, projection, await capture(), digest);
  async function rows() {return {headers: await db.all('select * from paper_context_snapshots'), attachments: await db.all('select * from paper_context_attachments'), items: await db.all('select * from paper_context_items order by context_item_id')};}
  return {db, owner, projection, loaded, capture, publish, rows};
}

/** Inject only physical exec/prepare failures; all other connection operations remain real. */
export function connectionWith(db: Connection, hooks: {exec?: (sql: string, next: () => Promise<void>) => Promise<void>; prepare?: (sql: string, next: () => ReturnType<Connection['prepare']>) => ReturnType<Connection['prepare']>}): Connection {
  return new Proxy(db, {get(target, property) {
    if (property === 'exec' && hooks.exec) return (sql: string) => hooks.exec?.(sql, () => target.exec(sql));
    if (property === 'prepare' && hooks.prepare) return (sql: string) => hooks.prepare?.(sql, () => target.prepare(sql));
    const value: unknown = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
  }});
}
