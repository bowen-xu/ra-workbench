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
import type {PluginSchemaStatus} from '../../src/plugin-data/migrations.mts';
import {authorizePluginData, pluginDataPolicy, type PluginDataPolicy} from '../../src/storage/plugin-data-policy.mts';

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
/** A plugin whose only table references a Core table. */
const LINKS = {
  backend: `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put_link({payload, write}) {await write('link_insert', [text(payload.id), text(payload.project)]); return payload.id;},
  async list_links({read}) {return (await read('link_list')).map(([id, project]) => ({id: id.value, project: project.value}));},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`,
  migration: 'create table sample_links__links (id text primary key, project_id text not null references research_projects(id) on delete cascade);',
  statements: {
    link_insert: ['write', 'insert into sample_links__links (id, project_id) values (?1, ?2)', [['text', false], ['text', false]], []],
    link_list: ['read', 'select id, project_id from sample_links__links order by id', [], [['text', false], ['text', false]]],
  } as const,
  operations: [['put_link', 'write'], ['list_links', 'read']] as const,
};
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

type Statement = readonly [string, string, readonly (readonly [string, boolean])[], readonly (readonly [string, boolean])[]];
interface PackageOptions {
  readonly adopts?: readonly string[]; readonly foreignKeyTargets?: readonly string[]; readonly triggers?: readonly string[];
  readonly views?: readonly string[]; readonly reads?: readonly string[];
  /** Replaces the sample backend with its statements and operations. */
  readonly backend?: string; readonly statements?: Readonly<Record<string, Statement>>; readonly operations?: readonly (readonly [string, 'read' | 'write'])[];
}
async function writePackage(directory: string, id: string, migrations: readonly string[], options: PackageOptions = {}): Promise<void> {
  const backend = options.backend ?? BACKEND, statements = options.statements ?? STATEMENTS;
  const operations = options.operations ?? [['list_notes', 'read'], ['put_note', 'write'], ['peek_core', 'read'], ['write_in_read', 'read'], ['erase_core', 'write'],
    ['crash', 'write'], ['stall', 'write'], ['list_legacy', 'read']] as const;
  const files: Record<string, string> = {'backend/main.mjs': backend};
  migrations.forEach((sql, index) => {files[`data/${String(index + 1).padStart(4, '0')}.sql`] = sql;});
  for (const [name, [, sql]] of Object.entries(statements)) files[`data/${name}.sql`] = sql;
  const manifest = {formatVersion: 3, id, version: '1.0.0', apiVersion: 1, dependencies: {required: [], optional: []},
    provides: [{id: 'sample.storage', version: 1}], consumes: {required: [], optional: []},
    backend: {protocolVersion: 1, entry: 'backend/main.mjs'},
    data: {
      adopts: options.adopts ?? [], foreignKeyTargets: options.foreignKeyTargets ?? [], triggers: options.triggers ?? [], views: options.views ?? [], reads: options.reads ?? [],
      migrations: migrations.map((sql, index) => ({version: index + 1, path: `data/${String(index + 1).padStart(4, '0')}.sql`, sha256: sha(sql)})),
      statements: Object.entries(statements).map(([name, [access, sql, parameters, columns]]) =>
        ({id: name, path: `data/${name}.sql`, sha256: sha(sql), access, parameters: fields(parameters), columns: fields(columns)})),
      operations: operations.map(([name, access]) => ({name, capability: 'sample.storage', access})),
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
  /** SQL of Core itself, outside any plugin's turn. */
  const core = (sql: string) => store.query(query => query.exec(sql));
  return {store, service, run, core, close};
}
const json = (value: unknown) => JSON.parse(Buffer.from(encodeJsonValue(value as JsonValue)).toString());
/** The refusal code of a plugin's schema, for assertions. */
const refusedCode = (status: PluginSchemaStatus | undefined): string | undefined => status?.kind === 'refused' ? status.error.code : undefined;
const code = (expected: string, outcome?: string) => (cause: unknown) => {
  assert.ok(cause instanceof PluginDataError, String(cause)); assert.equal(cause.code, expected);
  if (outcome !== undefined) assert.equal(cause.outcome, outcome); return true;
};

test('authorization keeps a plugin to its own objects', () => {
  const policy = (mode: 'migration' | 'operation', access: 'read' | 'write' = 'write', extra: Partial<PluginDataPolicy> = {}): PluginDataPolicy =>
    ({prefix: 'sample_notes__', mode, access, objects: ['legacy_notes'], hostTriggers: [], reads: [], references: [], ...extra});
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
  // Core's trigger on the plugin's table may change Core tables; the plugin's
  // own trigger, and a trigger nobody owns, may not.
  const hosted = policy('operation', 'write', {objects: ['legacy_notes', 'legacy_trim'], hostTriggers: ['legacy_gc'], reads: ['core_open_notes']});
  assert.equal(at(hosted, 18, 'gc_registry', null, 'legacy_gc'), 'allow');
  assert.equal(at(hosted, 20, 'legacy_notes', 'id', 'legacy_gc'), 'allow');
  assert.equal(at(hosted, 18, 'gc_registry', null, 'legacy_trim'), 'deny');
  assert.equal(at(hosted, 20, 'gc_registry', 'id', 'legacy_trim'), 'deny');
  assert.equal(at(hosted, 20, 'legacy_notes', 'id', 'unknown_trigger'), 'deny');
  assert.equal(at(hosted, 2, 'x', null, 'legacy_gc'), 'deny', "Core's trigger cannot change the schema in an operation");
  const readOnly = policy('operation', 'read', {hostTriggers: ['legacy_gc']});
  assert.equal(at(readOnly, 18, 'gc_registry', null, 'legacy_gc'), 'deny', 'a read operation changes nothing, through a trigger of Core neither');
  // Core data is read through the Core views the plugin declared, never
  // through their tables.
  const viewing = policy('operation', 'read', {reads: ['core_open_notes']});
  assert.equal(at(viewing, 20, 'core_open_notes', 'title'), 'allow', 'the view itself');
  assert.equal(at(viewing, 20, 'note_pages', 'title', 'core_open_notes'), 'allow', 'a table under the view');
  assert.equal(at(viewing, 31, null, 'ra_note_sort_key_v1', 'core_open_notes'), 'allow', "Core's view may call Core's functions");
  assert.equal(at(viewing, 20, 'note_pages', 'title'), 'deny');
  // A foreign key is checked by reading the parent key from inside the
  // plugin's statement, which the authorizer cannot tell from a direct read.
  const linking = policy('operation', 'write', {references: [['research_projects', 'id']]});
  assert.equal(at(linking, 20, 'research_projects', 'id'), 'allow');
  assert.equal(at(linking, 20, 'research_projects', 'title'), 'deny', 'only the referenced key column');
  assert.equal(at(linking, 18, 'research_projects'), 'deny');
  assert.equal(at(viewing, 20, 'note_pages', 'title', 'core_secret'), 'deny', 'a view the plugin did not declare');
  assert.equal(at(viewing, 18, 'note_pages', null, 'core_open_notes'), 'deny', 'a view is read, never written');
  assert.equal(at(viewing, 18, 'core_open_notes'), 'deny');
  assert.equal(at(viewing, 2, 'x', null, 'core_open_notes'), 'deny');
  for (const invalid of [{...op, hostTriggers: ['Bad']}, {...op, reads: 'core_open_notes'}, {...op, objects: undefined}]) assert.throws(() => pluginDataPolicy(invalid), /SQLITE_PLUGIN_POLICY_INVALID/u);
});

test('a new plugin creates its tables, stores, reads, retries and conflicts without any Core code for it', async t => {
  const f = await fixture(t); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  const app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: [], hostTriggers: [], references: []});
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
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 1, objects: [], hostTriggers: [], references: []});
  await app.run('put_note', {id: 'kept', body: 'v1', expectedRevision: 0}, 'k1');
  await app.close();
  await rm(f.packages, {recursive: true}); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: [], hostTriggers: [], references: []});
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
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [MIGRATIONS[0]!, 'create index sample_notes__legacy_body on legacy_notes (body);'], {adopts: ['legacy_notes', 'legacy_tags']});
  await writePackage(join(f.packages, 'grabber'), 'grabber', [], {adopts: ['legacy_coupled']});
  app = await start(t, f);
  const adopted = app.store.pluginSchema('sample-notes');
  assert.equal(adopted?.kind, 'ready', JSON.stringify(adopted?.kind === 'refused' ? adopted.error.toJSON() : adopted));
  // The plugin did not declare the trigger, so it is Core's and not one of the plugin's objects.
  assert.ok(adopted?.kind === 'ready' && adopted.objects.includes('legacy_notes') && adopted.objects.includes('sample_notes__legacy_body'));
  assert.deepEqual(adopted?.kind === 'ready' && adopted.hostTriggers, ['legacy_tags_trim']);
  assert.deepEqual(json(await app.run('list_legacy')), {bodies: ['旧资料']}, 'existing rows are read through the plugin');
  const grabber = app.store.pluginSchema('grabber');
  assert.equal(grabber?.kind === 'refused' && grabber.error.code, 'plugin_data_adoption_coupled');
  assert.deepEqual(await app.store.query(sql => sql.all('select table_name, plugin_id from plugin_data_adoptions order by table_name')),
    [{table_name: 'legacy_notes', plugin_id: 'sample-notes'}, {table_name: 'legacy_tags', plugin_id: 'sample-notes'}]);
  await app.close();
  // A later plugin cannot take what is already adopted.
  await writePackage(join(f.packages, 'rival'), 'rival', [], {adopts: ['legacy_notes', 'legacy_tags']});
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
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', [], {adopts: ['legacy_notes']});
  await writePackage(join(f.packages, 'rival'), 'rival', [], {adopts: ['legacy_notes']});
  app = await start(t, f);
  for (const id of ['sample-notes', 'rival']) {
    const status = app.store.pluginSchema(id);
    assert.equal(status?.kind === 'refused' && status.error.code, 'plugin_data_adoption_conflict', id);
  }
  assert.deepEqual(await app.store.query(sql => sql.all('select table_name from plugin_data_adoptions')), []);
});


test("a plugin's table may reference the Core tables it declared, and no other", async t => {
  const f = await fixture(t), directory = join(f.packages, 'sample-links');
  const write = (foreignKeyTargets: readonly string[]) => writePackage(directory, 'sample-links', [LINKS.migration],
    {backend: LINKS.backend, statements: LINKS.statements, operations: LINKS.operations, foreignKeyTargets});
  await mkdir(f.packages, {recursive: true});
  let app = await start(t, f);
  await app.store.query(sql => sql.exec('create table legacy_notes (id text primary key, body text not null);'));
  await app.close();
  // A reference nobody declared is refused, and its migration is rolled back.
  write([]);
  app = await start(t, f);
  const undeclared = app.store.pluginSchema('sample-links');
  assert.equal(undeclared?.kind === 'refused' && undeclared.error.code, 'plugin_data_foreign_key_undeclared');
  assert.equal(undeclared?.kind === 'refused' && undeclared.error.outcome, 'rolledBack');
  assert.equal(undeclared?.kind === 'refused' && undeclared.error.details.table, 'sample_links__links');
  assert.equal(undeclared?.kind === 'refused' && undeclared.error.details.target, 'research_projects');
  assert.equal(await app.store.query(sql => sql.get("select name from sqlite_master where name = 'sample_links__links'")), undefined, 'the table was rolled back');
  assert.deepEqual(await app.store.query(sql => sql.all("select version from plugin_data_migrations where plugin_id = 'sample-links'")), []);
  await assert.rejects(app.run('put_link', {id: 'x', project: 'p'}, 'r0', 'sample-links'), code('plugin_data_foreign_key_undeclared'));
  await app.close();
  // The target must exist, and it must be Core's rather than another plugin's.
  write(['no_such_table']);
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('sample-links')), 'plugin_data_reference_missing');
  await app.close();
  await writePackage(join(f.packages, 'rival'), 'rival', [], {adopts: ['legacy_notes']});
  write(['legacy_notes']);
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('sample-links')), 'plugin_data_reference_foreign');
  assert.equal(app.store.pluginSchema('rival')?.kind, 'ready');
  await app.close();
  await rm(join(f.packages, 'rival'), {recursive: true});
  // A declared Core table is granted; SQLite still enforces the reference,
  // and Core's own delete still cascades into the plugin's table.
  write(['research_projects']);
  app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-links'), {kind: 'ready', version: 1, objects: [], hostTriggers: [], references: [['research_projects', 'id']]},
    'the parent key column is what the plugin may read');
  await app.core("insert into research_projects (id, title, summary, created_at) values ('p1', '项目', '', '2026-01-01T00:00:00Z')");
  assert.deepEqual(json(await app.run('put_link', {id: 'l1', project: 'p1'}, 'r1', 'sample-links')), 'l1');
  await assert.rejects(app.run('put_link', {id: 'l2', project: 'missing'}, 'r2', 'sample-links'), (cause: unknown) => {
    assert.ok(cause instanceof PluginDataError, String(cause)); if (!(cause instanceof PluginDataError)) return false;
    assert.equal(cause.code, 'plugin_data_sql_failed'); assert.equal(cause.outcome, 'rolledBack');
    assert.equal(cause.details.sqliteCode, 'ConstraintViolation'); assert.equal(cause.details.sqliteExtendedCode, 787, 'SQLITE_CONSTRAINT_FOREIGNKEY'); return true;
  });
  assert.deepEqual(json(await app.run('list_links', {}, undefined, 'sample-links')), [{id: 'l1', project: 'p1'}], 'the refused row was rolled back');
  await app.core("delete from research_projects where id = 'p1'");
  assert.deepEqual(json(await app.run('list_links', {}, undefined, 'sample-links')), []);
  await app.close();
});

/** Legacy tables with triggers of both owners, and a Core view to read. */
const LEGACY_SCHEMA = `create table legacy_notes (id text primary key, body text not null, project_id text references research_projects(id) on delete cascade);
create table legacy_tags (note_id text not null references legacy_notes(id) on delete cascade, tag text not null);
create table gc_registry (note_id text primary key);
create trigger legacy_gc after insert on legacy_notes begin insert into gc_registry values (new.id); end;
create trigger legacy_trim after delete on legacy_notes begin delete from legacy_tags where note_id = old.id; end;
create trigger legacy_tags_trim after delete on legacy_tags when not exists (select 1 from legacy_tags where note_id = old.note_id)
  begin update legacy_notes set body = body where id = old.note_id; end;
create view legacy_open as select id from legacy_notes where body <> '';
create view core_open_notes as select id, title from note_pages where status = 'active';`;
const LEGACY = {
  backend: `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async legacy_insert({payload, write}) {await write('legacy_insert', [text(payload.id), text(payload.body), payload.project ? text(payload.project) : {kind: 'null', value: null}]); return null;},
  async legacy_delete({payload, write}) {await write('legacy_delete', [text(payload.id)]); return null;},
  async tag_insert({payload, write}) {await write('tag_insert', [text(payload.note), text(payload.tag)]); return null;},
  async tag_delete({payload, write}) {await write('tag_delete', [text(payload.note), text(payload.tag)]); return null;},
  async open({read}) {return (await read('open_read')).map(([id]) => id.value);},
  async view({read}) {return (await read('view_read')).map(([id]) => id.value);},
  async table({read}) {return (await read('table_read')).map(([id]) => id.value);},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`,
  statements: {
    legacy_insert: ['write', 'insert into legacy_notes (id, body, project_id) values (?1, ?2, ?3)', [['text', false], ['text', false], ['text', true]], []],
    legacy_delete: ['write', 'delete from legacy_notes where id = ?1', [['text', false]], []],
    tag_insert: ['write', 'insert into legacy_tags (note_id, tag) values (?1, ?2)', [['text', false], ['text', false]], []],
    tag_delete: ['write', 'delete from legacy_tags where note_id = ?1 and tag = ?2', [['text', false], ['text', false]], []],
    open_read: ['read', 'select id from legacy_open order by id', [], [['text', false]]],
    view_read: ['read', 'select id from core_open_notes order by id', [], [['text', false]]],
    table_read: ['read', 'select id from note_pages order by id', [], [['text', false]]],
  } as const,
  operations: [['legacy_insert', 'write'], ['legacy_delete', 'write'], ['tag_insert', 'write'], ['tag_delete', 'write'], ['open', 'read'],
    ['view', 'read'], ['table', 'read']] as const,
};

test('an adopted table keeps the triggers of both owners apart, and reads Core only through its declared views', async t => {
  const f = await fixture(t), directory = join(f.packages, 'legacy');
  const write = (options: PackageOptions) => writePackage(directory, 'legacy', ['create index legacy__body on legacy_notes (body);'],
    {backend: LEGACY.backend, statements: LEGACY.statements, operations: LEGACY.operations, ...options});
  await mkdir(f.packages, {recursive: true});
  let app = await start(t, f);
  await app.store.query(sql => sql.exec(LEGACY_SCHEMA));
  await app.core("insert into research_projects (id, title, summary, created_at) values ('p1', '项目', '', '2026-01-01T00:00:00Z')");
  await app.core("insert into note_pages (id, title, created_at, updated_at) values ('n1', '笔记', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')");
  await app.close();
  // The reference to the Core table has to be declared like any other.
  write({adopts: ['legacy_notes', 'legacy_tags'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  // A trigger the plugin claims may act only on its own tables: the one
  // keeping Core's registry is Core's, whoever declares it.
  write({adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim', 'legacy_gc'],
    views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  // A view the plugin claims reads only its own tables.
  write({adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'],
    views: ['legacy_open', 'core_open_notes'], reads: []});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  // A Core view that reads the plugin's tables, or a Core trigger on a Core
  // table that reaches into them, blocks the takeover.
  await writePackage(directory, 'legacy', ['create index legacy__body on legacy_notes (body);'], {backend: LEGACY.backend, statements: LEGACY.statements, operations: LEGACY.operations,
    adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  await app.store.query(sql => sql.exec('create view core_reader as select id from legacy_notes;'));
  await app.close();
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  let reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('drop view core_reader; create trigger core_reach after insert on gc_registry begin insert into legacy_tags values (new.note_id, ""); end;'));
  await reopened.close();
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('drop trigger core_reach;'));
  await reopened.close();
  write({adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  const ready = app.store.pluginSchema('legacy');
  assert.ok(ready?.kind === 'ready');
  assert.deepEqual(ready.objects, ['legacy__body', 'legacy_notes', 'legacy_open', 'legacy_tags', 'legacy_tags_trim', 'legacy_trim']);
  assert.deepEqual(ready.hostTriggers, ['legacy_gc'], "the registry trigger stays Core's");
  assert.deepEqual(ready.references, [['research_projects', 'id']]);
  // The plugin writes its table; Core's trigger on it fills Core's registry.
  await app.run('legacy_insert', {id: 'a', body: '一', project: 'p1'}, 'i1', 'legacy');
  await app.run('legacy_insert', {id: 'b', body: ''}, 'i2', 'legacy');
  await assert.rejects(app.run('legacy_insert', {id: 'c', body: '三', project: 'missing'}, 'i3', 'legacy'), code('plugin_data_sql_failed', 'rolledBack'));
  assert.deepEqual((await app.store.query(sql => sql.all('select note_id from gc_registry'))).map(row => row.note_id), ['a', 'b'], "Core's trigger on the plugin's table filled Core's registry");
  // The plugin's own triggers act on its own tables, and its view is its own.
  await app.run('tag_insert', {note: 'a', tag: 'x'}, 't1', 'legacy');
  await app.run('tag_insert', {note: 'a', tag: 'y'}, 't2', 'legacy');
  await app.run('tag_delete', {note: 'a', tag: 'x'}, 't3', 'legacy');
  await app.run('tag_delete', {note: 'a', tag: 'y'}, 't4', 'legacy');
  assert.deepEqual(json(await app.run('open', {}, undefined, 'legacy')), ['a'], "the plugin's view filters its own table");
  await app.run('tag_insert', {note: 'a', tag: 'x'}, 't5', 'legacy');
  await app.run('legacy_delete', {id: 'a'}, 'd1', 'legacy');
  assert.deepEqual(await app.store.query(sql => sql.all('select note_id from legacy_tags')), [], "the plugin's trigger removed the tags");
  // Core data is read through the declared view, never through the table.
  assert.deepEqual(json(await app.run('view', {}, undefined, 'legacy')), ['n1']);
  await assert.rejects(app.run('table', {}, undefined, 'legacy'), code('plugin_data_denied'));
  await app.core("delete from research_projects where id = 'p1'");
  assert.deepEqual((await app.store.query(sql => sql.all('select id from legacy_notes'))).map(row => row.id), ['b'], "the note without a project stayed");
  assert.deepEqual(await app.store.query(sql => sql.all('select id from legacy_notes where project_id is not null')), [], "Core's delete cascaded into the adopted table");
  await app.close();
  // Every declaration is checked again on the next start.
  await writePackage(directory, 'legacy', ['create index legacy__body on legacy_notes (body);'], {backend: LEGACY.backend, statements: LEGACY.statements, operations: LEGACY.operations,
    adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim', 'no_such_trigger'],
    views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_trigger_missing');
  await app.close();
  await writePackage(directory, 'legacy', ['create index legacy__body on legacy_notes (body);'], {backend: LEGACY.backend, statements: LEGACY.statements, operations: LEGACY.operations,
    adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['no_such_view']});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_read_missing');
  await app.close();
  // A view that belongs to another plugin is not a Core view.
  write({adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['core_open_notes']});
  await writePackage(join(f.packages, 'reader'), 'reader', [], {reads: ['legacy_open']});
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('reader')), 'plugin_data_read_foreign');
  const owner = app.store.pluginSchema('legacy');
  assert.equal(owner?.kind, 'ready');
  await app.close();
});
