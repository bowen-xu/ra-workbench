import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {LEGACY, LEGACY_SCHEMA, LINKS, code, fixture, json, refusedCode, start, writePackage, type PackageOptions} from './plugin-data-fixture.mts';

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
  assert.deepEqual(app.store.pluginSchema('sample-links'), {kind: 'ready', version: 1, objects: [], hostTriggers: [], references: [['research_projects', 'id']], crossings: []},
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
  // table that reaches into them, may remain for now. Core records each one
  // when the table is first taken over, refuses anything added later, and drops
  // the record once the object is gone.
  app = await start(t, f);
  await app.store.query(sql => sql.exec('create view core_reader as select id from legacy_notes;'));
  await app.close();
  await writePackage(directory, 'legacy', ['create index legacy__body on legacy_notes (body);'], {backend: LEGACY.backend, statements: LEGACY.statements, operations: LEGACY.operations,
    adopts: ['legacy_notes', 'legacy_tags'], foreignKeyTargets: ['research_projects'], triggers: ['legacy_trim', 'legacy_tags_trim'], views: ['legacy_open'], reads: ['core_open_notes']});
  app = await start(t, f);
  let ready = app.store.pluginSchema('legacy');
  assert.ok(ready?.kind === 'ready');
  assert.deepEqual(ready.crossings, [{kind: 'view', name: 'core_reader', table: 'legacy_notes'}]);
  const recorded = () => app.store.query(sql => sql.all('select kind, object_name, table_name from plugin_data_crossings')).then(rows => rows.map(row => [row.kind, row.object_name, row.table_name]));
  assert.deepEqual(await recorded(), [['view', 'core_reader', 'legacy_notes']]);
  await app.close();
  // Added after the takeover: refused.
  let reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('create trigger core_reach after insert on gc_registry begin insert into legacy_tags values (new.note_id, ""); end;'));
  await reopened.close();
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  // Removed by Core: the record goes with the object, and a returning object counts as new.
  reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('drop trigger core_reach; drop view core_reader;'));
  await reopened.close();
  app = await start(t, f);
  ready = app.store.pluginSchema('legacy');
  assert.ok(ready?.kind === 'ready'); assert.deepEqual(ready.crossings, []); assert.deepEqual(await recorded(), []);
  await app.close();
  reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('create view core_reader as select id from legacy_notes;'));
  await reopened.close();
  app = await start(t, f);
  assert.equal(refusedCode(app.store.pluginSchema('legacy')), 'plugin_data_adoption_coupled');
  await app.close();
  reopened = await start(t, f);
  await reopened.store.query(sql => sql.exec('drop view core_reader;'));
  await reopened.close();
  app = await start(t, f);
  ready = app.store.pluginSchema('legacy');
  assert.ok(ready?.kind === 'ready');
  assert.deepEqual(ready.objects, ['legacy__body', 'legacy_notes', 'legacy_open', 'legacy_tags', 'legacy_tags_trim', 'legacy_trim']);
  assert.deepEqual(ready.hostTriggers, ['legacy_gc'], "the registry trigger stays Core's");
  assert.deepEqual(ready.references, [['research_projects', 'id']]);
  assert.deepEqual(ready.crossings, []);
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
