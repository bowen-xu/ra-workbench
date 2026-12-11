import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {authorizePluginData, pluginDataPolicy, type PluginDataPolicy} from '../../src/storage/plugin-data-policy.mts';
import {MIGRATIONS, STATEMENTS, code, fixture, json, refusedCode, start, writePackage} from './plugin-data-fixture.mts';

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
  assert.equal(at(op, 20, 'json_each', 'value'), 'allow', 'built-in JSON1 table-valued read');
  assert.equal(at(op, 18, 'json_each'), 'deny', 'json_each is read-only');
  assert.equal(at(op, 20, 'pragma_table_info', 'name'), 'deny', 'pragma table-valued functions stay denied');
  assert.equal(at(op, 31, null, 'ra_note_sort_key_v1'), 'deny');
  // SQLite names a common table expression, or the plugin's own object, where it
  // names a trigger or view. That SQL is the plugin's own: it reaches the
  // plugin's tables and no other, whatever the context is called.
  assert.equal(at(op, 20, 'sample_notes__notes', 'id', 'k'), "allow", "the plugin's SQL inside its own context");
  assert.equal(at(op, 20, 'note_pages', 'id', 'k'), 'deny', 'a context name grants nothing');
  assert.equal(authorizePluginData(op, {code: 20, argument1: 'sample_notes__notes', argument2: 'id', database: 'temp', accessor: null}), 'deny');
  // Core's trigger on the plugin's table may change Core tables; the plugin's
  // own trigger, and a trigger nobody owns, may not.
  const hosted = policy('operation', 'write', {objects: ['legacy_notes', 'legacy_trim'], hostTriggers: ['legacy_gc'], reads: ['core_open_notes']});
  assert.equal(at(hosted, 18, 'gc_registry', null, 'legacy_gc'), 'allow');
  assert.equal(at(hosted, 20, 'legacy_notes', 'id', 'legacy_gc'), 'allow');
  assert.equal(at(hosted, 18, 'gc_registry', null, 'legacy_trim'), 'deny');
  assert.equal(at(hosted, 20, 'gc_registry', 'id', 'legacy_trim'), 'deny');
  assert.equal(at(hosted, 20, 'legacy_notes', 'id', 'unknown_trigger'), 'allow', 'a context nobody registered is the plugin\'s own SQL');
  assert.equal(at(hosted, 20, 'gc_registry', 'id', 'unknown_trigger'), 'deny');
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
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: [], hostTriggers: [], references: [], crossings: []});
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
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 1, objects: [], hostTriggers: [], references: [], crossings: []});
  await app.run('put_note', {id: 'kept', body: 'v1', expectedRevision: 0}, 'k1');
  await app.close();
  await rm(f.packages, {recursive: true}); await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: [], hostTriggers: [], references: [], crossings: []});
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

test('a node plugin backend starts even when PATH lacks node (packaged macOS GUI launch)', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS);
  const app = await start(t, f);
  const previousPath = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  try {
    assert.deepEqual(json(await app.run('put_note', {id: 'gui', body: 'Finder', expectedRevision: 0}, 'gui-1')), {id: 'gui', revision: 1});
    assert.deepEqual(json(await app.run('list_notes')), {notes: [{id: 'gui', body: 'Finder', revision: 1}]});
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});

test('statementsBundle loads verified SQL from one file and rejects per-statement tampering', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-notes'), 'sample-notes', MIGRATIONS, {bundleStatements: true});
  const app = await start(t, f);
  assert.deepEqual(app.store.pluginSchema('sample-notes'), {kind: 'ready', version: 2, objects: [], hostTriggers: [], references: [], crossings: []});
  assert.deepEqual(json(await app.run('put_note', {id: 'b1', body: 'bundled', expectedRevision: 0}, 'b-1')), {id: 'b1', revision: 1});
  assert.deepEqual(json(await app.run('list_notes')), {notes: [{id: 'b1', body: 'bundled', revision: 1}]});
  await app.close();

  // Tampering a single statement inside the bundle (even if bundle sha256 were recomputed)
  // must still be caught by the individual statement sha256.
  const {readFile, writeFile} = await import('node:fs/promises');
  const {createHash} = await import('node:crypto');
  const pkgDir = join(f.packages, 'sample-notes');
  const bundlePath = join(pkgDir, 'data/statements.bundle.json');
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8')) as {formatVersion: 1; statements: Record<string, string>};
  bundle.statements.list = 'select id, body, revision from sample_notes__notes /* tampered */';
  const tamperedBundle = JSON.stringify(bundle) + '\n';
  await writeFile(bundlePath, tamperedBundle);
  const manifestPath = join(pkgDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {data: {statementsBundle: {sha256: string}}};
  manifest.data.statementsBundle.sha256 = createHash('sha256').update(tamperedBundle).digest('hex');
  await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(() => start(t, f), (cause: unknown) =>
    cause instanceof Error && 'code' in cause && (cause as {code: unknown}).code === 'runtime_plugin_data_digest_mismatch');
});



