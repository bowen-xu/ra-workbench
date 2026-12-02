import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {chmod, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {authorizePluginData, type PluginDataPolicy} from '../../src/storage/plugin-data-policy.mts';

/** A plugin Core has never seen, built here so Core holds no code for it. */
const sdk = pathToFileURL(createRequire(import.meta.url).resolve('@research-assistant/workbench-backend-sdk/plugin-backend')).href;
const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
const integer = value => ({kind: 'integer', value: BigInt(value)});
await serveBackend({
  async list_notes({read}) {
    return {notes: (await read('list')).map(([id, body, revision]) => ({id: id.value, body: body.value, revision: Number(revision.value)}))};
  },
  async put_note({payload, read, write}) {
    const current = (await read('revision', [text(payload.id)]))[0]?.[0]?.value ?? 0n;
    if (current !== BigInt(payload.expectedRevision)) throw new BackendFailure('sample_revision_conflict', 'stale', {current: Number(current)});
    const next = current + 1n;
    if (current === 0n) await write('insert', [text(payload.id), text(payload.body), integer(next)]);
    else await write('update', [text(payload.id), text(payload.body), integer(next)]);
    return {id: payload.id, revision: Number(next)};
  },
  async peek_core({read}) {return {rows: (await read('peek_core')).length};},
  async write_in_read({write}) {await write('insert', [text('x'), text('x'), integer(1)]); return null;},
  async erase_core({write}) {await write('erase_core'); return null;},
  async crash({write}) {await write('insert', [text('crash'), text('lost'), integer(1)]); process.exit(3);},
  async stall() {return new Promise(() => {});},
  async list_legacy({read}) {return {bodies: (await read('legacy_list')).map(([body]) => body.value)};},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const MIGRATIONS = [
  'create table sample_notes__notes (id text primary key, body text not null, revision integer not null check (revision >= 1));',
  'alter table sample_notes__notes add column archived integer not null default 0;\ncreate index sample_notes__notes_archived on sample_notes__notes (archived);',
];
const STATEMENTS = {
  list: ['read', 'select id, body, revision from sample_notes__notes order by id', [], [['text', false], ['text', false], ['integer', false]]],
  revision: ['read', 'select revision from sample_notes__notes where id = ?1', [['text', false]], [['integer', false]]],
  insert: ['write', 'insert into sample_notes__notes (id, body, revision) values (?1, ?2, ?3)', [['text', false], ['text', false], ['integer', false]], []],
  update: ['write', 'update sample_notes__notes set body = ?2, revision = ?3 where id = ?1', [['text', false], ['text', false], ['integer', false]], []],
  peek_core: ['read', 'select version from schema_migrations', [], [['integer', false]]],
  erase_core: ['write', 'delete from note_pages', [], []],
  legacy_list: ['read', 'select body from legacy_notes order by id', [], [['text', false]]],
} as const;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const fields = (list: readonly (readonly [string, boolean])[]) => list.map(([dataType, nullable]) => ({dataType, nullable}));

async function writePackage(directory: string, id: string, migrations: readonly string[], adopts: readonly string[] = []): Promise<void> {
  const files: Record<string, string> = {'backend/main.mjs': BACKEND};
  migrations.forEach((sql, index) => {files[`data/${String(index + 1).padStart(4, '0')}.sql`] = sql;});
  for (const [name, [, sql]] of Object.entries(STATEMENTS)) files[`data/${name}.sql`] = sql;
  const manifest = {formatVersion: 3, id, version: '1.0.0', apiVersion: 1, dependencies: {required: [], optional: []},
    provides: [{id: 'sample.storage', version: 1}], consumes: {required: [], optional: []},
    backend: {protocolVersion: 1, entry: 'backend/main.mjs'},
    data: {
      adopts,
      migrations: migrations.map((sql, index) => ({version: index + 1, path: `data/${String(index + 1).padStart(4, '0')}.sql`, sha256: sha(sql)})),
      statements: Object.entries(STATEMENTS).map(([name, [access, sql, parameters, columns]]) =>
        ({id: name, path: `data/${name}.sql`, sha256: sha(sql), access, parameters: fields(parameters), columns: fields(columns)})),
      operations: [['list_notes', 'read'], ['put_note', 'write'], ['peek_core', 'read'], ['write_in_read', 'read'], ['erase_core', 'write'],
        ['crash', 'write'], ['stall', 'write'], ['list_legacy', 'read']].map(([name, access]) => ({name, capability: 'sample.storage', access})),
    }};
  files['manifest.json'] = JSON.stringify(manifest);
  for (const [name, text] of Object.entries(files)) {await mkdir(join(directory, dirname(name)), {recursive: true}); await writeFile(join(directory, name), text);}
  await chmod(join(directory, 'backend/main.mjs'), 0o755);
}

interface Fixture {readonly root: string; readonly packages: string; readonly data: string; readonly closers: (() => Promise<void>)[]}
async function fixture(t: TestContext): Promise<Fixture> {
  const parent = resolve('.tmp/plugin-data'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-')), closers: (() => Promise<void>)[] = [];
  // Every run closes its database before the files are removed.
  t.after(async () => {for (const close of closers.reverse()) await close(); await rm(root, {recursive: true, force: true});});
  return {root, packages: join(root, 'packages'), data: join(root, 'data'), closers};
}
/** One application run: the selected packages, migrated, then served. */
async function start(t: TestContext, f: Fixture, deadlineMs = 5_000) {
  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog, {deadlineMs});
  const listing = await catalog.discover();
  const pluginData = (await Promise.all(listing.packages.map(item => service.declaration(item.packageKey)))).filter(item => item !== undefined);
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData}));
  service.attach(store);
  let closed = false;
  const close = async () => {if (closed) return; closed = true; await service.shutdown(); await store.sharedAgentConnection().close(); await catalog[Symbol.asyncDispose](); runtime.close();};
  f.closers.push(close);
  const key = (id: string) => listing.packages.find(item => (item.manifest as {id: string}).id === id)!.packageKey;
  const run = (operation: string, payload: JsonValue = {}, requestId?: string, id = 'sample-notes') =>
    service.run({packageKey: key(id), capability: 'sample.storage', operation, payload, ...(requestId === undefined ? {} : {requestId})});
  return {store, service, run, close};
}
const json = (value: unknown) => JSON.parse(Buffer.from(encodeJsonValue(value as JsonValue)).toString());
const code = (expected: string, outcome?: string) => (cause: unknown) => {
  assert.ok(cause instanceof PluginDataError, String(cause)); assert.equal(cause.code, expected);
  if (outcome !== undefined) assert.equal(cause.outcome, outcome); return true;
};

test('authorization keeps a plugin to its own objects', () => {
  const policy = (mode: 'migration' | 'operation', access: 'read' | 'write' = 'write'): PluginDataPolicy => ({prefix: 'sample_notes__', mode, access, objects: ['legacy_notes']});
  const at = (p: PluginDataPolicy, code: number, argument1: string | null = null, argument2: string | null = null, accessor: string | null = null) =>
    authorizePluginData(p, {code, argument1, argument2, database: 'main', accessor});
  const op = policy('operation'), reader = policy('operation', 'read'), migration = policy('migration');
  assert.equal(at(op, 20, 'sample_notes__notes', 'id'), 'allow');
  assert.equal(at(op, 20, 'note_pages', 'id'), 'deny');
  assert.equal(at(op, 18, 'legacy_notes'), 'allow', 'an adopted table');
  assert.equal(at(migration, 1, 'sqlite_autoindex_legacy_notes_1', 'legacy_notes'), 'allow');
  assert.equal(at(op, 18, 'sample_notes__notes'), 'allow');
  assert.equal(at(reader, 18, 'sample_notes__notes'), 'deny');
  assert.equal(at(op, 2, 'sample_notes__other'), 'deny', 'no schema change outside migrations');
  assert.equal(at(migration, 2, 'sample_notes__other'), 'allow');
  assert.equal(at(migration, 2, 'agent_hijack'), 'deny');
  assert.equal(at(migration, 7, 'sample_notes__trigger', 'note_pages'), 'deny', 'no trigger on Core tables');
  for (const action of [19, 22, 24, 25, 28, 32]) assert.equal(at(op, action, 'x'), 'deny', `action ${action}`);
  assert.equal(at(op, 19, 'data_version'), 'allow', 'read by FTS5');
  assert.equal(at(op, 19, 'data_version', '1'), 'deny');
  assert.equal(at(migration, 18, 'sqlite_master'), 'allow', 'schema upkeep during DDL');
  assert.equal(at(op, 18, 'sqlite_master'), 'deny');
  assert.equal(at(migration, 1, 'sqlite_autoindex_sample_notes__notes_1', 'sample_notes__notes'), 'allow');
  assert.equal(at(migration, 1, 'sqlite_autoindex_note_pages_1', 'note_pages'), 'deny');
  assert.equal(at(op, 31, null, 'json_extract'), 'allow');
  assert.equal(at(op, 31, null, 'ra_note_sort_key_v1'), 'deny');
  assert.equal(at(op, 20, 'sample_notes__notes', 'id', 'core_trigger'), 'deny', 'statements of foreign triggers');
  assert.equal(authorizePluginData(op, {code: 20, argument1: 'sample_notes__notes', argument2: 'id', database: 'temp', accessor: null}), 'deny');
});

test('a new plugin creates its tables, stores, reads, retries and conflicts without any Core code for it', async t => {
  const f = await fixture(t); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  const app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: []});
  assert.deepEqual(json(await app.run('put_note', {id: 'a', body: '第一版', expectedRevision: 0}, 'r1')), {id: 'a', revision: 1});
  assert.deepEqual(json(await app.run('put_note', {id: 'a', body: '第一版', expectedRevision: 0}, 'r1')), {id: 'a', revision: 1}, 'a retry returns the first result');
  await assert.rejects(app.run('put_note', {id: 'a', body: '别的', expectedRevision: 0}, 'r1'), code('plugin_operation_request_reused'));
  await assert.rejects(app.run('put_note', {id: 'a', body: '旧版', expectedRevision: 0}, 'r2'), code('sample_revision_conflict', 'rolledBack'));
  await assert.rejects(app.run('put_note', {id: 'b', body: 'x', expectedRevision: 0}), code('plugin_operation_request_id_required', 'notStarted'));
  assert.deepEqual(json(await app.run('list_notes')), {notes: [{id: 'a', body: '第一版', revision: 1}]});
  await app.close();
  const reopened = await start(t, f);
  assert.deepEqual(json(await reopened.run('list_notes')), {notes: [{id: 'a', body: '第一版', revision: 1}]}, 'kept across a restart');
});

test('a plugin cannot read or change Core data, nor write from a read', async t => {
  const f = await fixture(t); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  const app = await start(t, f);
  await assert.rejects(app.run('peek_core'), code('plugin_data_denied'));
  await assert.rejects(app.run('erase_core', {}, 'e1'), code('plugin_data_denied', 'rolledBack'));
  await assert.rejects(app.run('write_in_read'), code('plugin_data_statement_unavailable'));
  assert.deepEqual(json(await app.run('list_notes')), {notes: []});
  // Core statements run normally once the plugin's turn ended.
  assert.ok(await app.store.query(sql => sql.get('select count(*) as count from schema_migrations')));
});

test('a crashed or silent backend is rolled back and replaced', async t => {
  const f = await fixture(t); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  const app = await start(t, f, 1_500);
  await assert.rejects(app.run('crash', {}, 'c1'), code('plugin_backend_exited', 'rolledBack'));
  await assert.rejects(app.run('stall', {}, 's1'), code('plugin_backend_timeout', 'rolledBack'));
  assert.deepEqual(json(await app.run('list_notes')), {notes: []}, 'nothing from either transaction remains');
  assert.deepEqual(json(await app.run('put_note', {id: 'after', body: 'ok', expectedRevision: 0}, 'p1')), {id: 'after', revision: 1});
});

test('upgrades run once; changed, newer and foreign schemas refuse only that plugin', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS.slice(0, 1));
  let app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 1, objects: []});
  await app.run('put_note', {id: 'kept', body: 'v1', expectedRevision: 0}, 'k1');
  await app.close();
  await rm(f.packages, {recursive: true}); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: []});
  assert.deepEqual(json(await app.run('list_notes')), {notes: [{id: 'kept', body: 'v1', revision: 1}]}, 'data kept through the upgrade');
  await app.close();
  const database = await sqlite3.open(join(f.data, 'research-assistant.sqlite3'));
  try {assert.deepEqual((await database.all("select version from plugin_data_migrations where plugin_id = 'sample-notes' order by version")).map(row => Number(row.version)), [1, 2]);}
  finally {await database.close();}

  await rm(f.packages, {recursive: true}); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS.slice(0, 1));
  app = await start(t, f);
  const newer = app.store.pluginSchema('sample-notes');
  assert.equal(newer?.kind === 'refused' && newer.error.code, 'plugin_data_schema_newer');
  await assert.rejects(app.run('list_notes'), code('plugin_data_schema_newer'));
  await app.close();

  await rm(f.packages, {recursive: true});
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [MIGRATIONS[0] + '\n-- edited', MIGRATIONS[1]!]);
  await writePackage(join(f.packages, 'other'), 'other', ['create table agent_hijack (id text);']);
  app = await start(t, f);
  const changed = app.store.pluginSchema('sample-notes'), foreign = app.store.pluginSchema('other');
  assert.equal(changed?.kind === 'refused' && changed.error.code, 'plugin_data_migration_changed');
  assert.equal(foreign?.kind === 'refused' && foreign.error.code, 'plugin_data_migration_failed');
  assert.equal(await app.store.query(sql => sql.get("select name from sqlite_master where name = 'agent_hijack'")), undefined, 'the foreign table was rolled back');
});

test('a plugin takes over isolated tables of a frozen migration, and only those', async t => {
  const f = await fixture(t);
  // Tables an earlier Core created: an island, and one a Core table refers to.
  await mkdir(f.packages, {recursive: true});
  let app = await start(t, f);
  await app.store.query(sql => sql.exec(`create table legacy_notes (id text primary key, body text not null);
    create table legacy_tags (note_id text not null references legacy_notes(id) on delete cascade, tag text not null);
    create trigger legacy_tags_trim after delete on legacy_notes begin delete from legacy_tags where note_id = old.id; end;
    insert into legacy_notes values ('n1', '旧资料');
    create table legacy_coupled (id text primary key);
    create table core_owner (id text primary key, target text references legacy_coupled(id));`));
  await app.close();
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [MIGRATIONS[0]!, 'create index sample_notes__legacy_body on legacy_notes (body);'], ['legacy_notes', 'legacy_tags']);
  await writePackage(join(f.packages, 'grabber'), 'grabber', [], ['legacy_coupled']);
  app = await start(t, f);
  const adopted = app.store.pluginSchema('sample-notes');
  assert.equal(adopted?.kind, 'ready', JSON.stringify(adopted?.kind === 'refused' ? adopted.error.toJSON() : adopted));
  assert.ok(adopted?.kind === 'ready' && adopted.objects.includes('legacy_tags_trim') && adopted.objects.includes('sample_notes__legacy_body'));
  assert.deepEqual(json(await app.run('list_legacy')), {bodies: ['旧资料']}, 'existing rows are read through the plugin');
  const grabber = app.store.pluginSchema('grabber');
  assert.equal(grabber?.kind === 'refused' && grabber.error.code, 'plugin_data_adoption_coupled');
  assert.deepEqual(await app.store.query(sql => sql.all('select table_name, plugin_id from plugin_data_adoptions order by table_name')),
    [{table_name: 'legacy_notes', plugin_id: 'sample-notes'}, {table_name: 'legacy_tags', plugin_id: 'sample-notes'}]);
  await app.close();
  // A later plugin cannot take what is already adopted.
  await writePackage(join(f.packages, 'rival'), 'rival', [], ['legacy_notes', 'legacy_tags']);
  app = await start(t, f);
  const rival = app.store.pluginSchema('rival');
  assert.equal(rival?.kind === 'refused' && rival.error.code, 'plugin_data_adoption_conflict');
  assert.equal(app.store.pluginSchema('sample-notes')?.kind, 'ready');
});

test('two plugins asking for the same table in one start both go without', async t => {
  const f = await fixture(t);
  await mkdir(f.packages, {recursive: true});
  let app = await start(t, f);
  await app.store.query(sql => sql.exec('create table legacy_notes (id text primary key, body text not null);'));
  await app.close();
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [], ['legacy_notes']);
  await writePackage(join(f.packages, 'rival'), 'rival', [], ['legacy_notes']);
  app = await start(t, f);
  for (const id of ['sample-notes', 'rival']) {
    const status = app.store.pluginSchema(id);
    assert.equal(status?.kind === 'refused' && status.error.code, 'plugin_data_adoption_conflict', id);
  }
  assert.deepEqual(await app.store.query(sql => sql.all('select table_name from plugin_data_adoptions')), []);
});
