import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {notifyDeleteListeners} from '../../src/plugin-data/delete-notifications.mts';
import {LEGACY, LEGACY_SCHEMA, LINKS, code, fixture, json, refusedCode, sdk, start, writePackage, type PackageOptions} from './plugin-data-fixture.mts';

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

test('cross-plugin delete notifications run in the same transaction under each subscriber policy and roll back atomically', async t => {
  const f = await fixture(t);
  await mkdir(f.packages, {recursive: true});
  const ownerBackend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put_item({payload, write}) {await write('put', [text(payload.id)]); return payload.id;},
  async delete_item({payload, read, write, notifyDelete}) {
    await write('remove', [text(payload.id)]);
    const notified = await notifyDelete('demo.item', payload.id);
    const remaining = (await read('list')).map(([id]) => id.value);
    return {notified: Number(notified), remaining};
  },
  async read_notify({payload, notifyDelete}) {await notifyDelete('demo.item', payload.id); return null;},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
  const watcherBackend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async bind({payload, write}) {
    await write('put_ref', [text(payload.id), text(payload.target)]);
    await write('put_mirror', [text(payload.id), text(payload.target)]);
    return payload.id;
  },
  async inspect({read}) {
    return {
      refs: (await read('list_refs')).map(([id, target, state]) => ({id: id.value, target: target.value, state: state.value})),
      mirrors: (await read('list_mirrors')).map(([id, target]) => ({id: id.value, target: target.value})),
    };
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
  const ownerDir = join(f.packages, 'owner-items'), watcherDir = join(f.packages, 'watcher-links');
  await writePackage(ownerDir, 'owner-items', ['create table owner_items__items (id text primary key);'], {
    backend: ownerBackend,
    statements: {
      put: ['write', 'insert into owner_items__items (id) values (?1)', [['text', false]], []],
      remove: ['write', 'delete from owner_items__items where id = ?1', [['text', false]], []],
      list: ['read', 'select id from owner_items__items order by id', [], [['text', false]]],
    },
    operations: [['put_item', 'write'], ['delete_item', 'write'], ['read_notify', 'read']],
  });
  await writePackage(watcherDir, 'watcher-links', [
    `create table watcher_links__refs (id text primary key, target_id text, state text not null default 'active');
create trigger watcher_links__detached after update of target_id on watcher_links__refs when new.target_id is null
begin update watcher_links__refs set state = 'missing' where id = new.id; end;
create table watcher_links__mirror (id text primary key, target_id text);`,
  ], {
    backend: watcherBackend,
    statements: {
      put_ref: ['write', 'insert into watcher_links__refs (id, target_id) values (?1, ?2)', [['text', false], ['text', false]], []],
      put_mirror: ['write', 'insert into watcher_links__mirror (id, target_id) values (?1, ?2)', [['text', false], ['text', false]], []],
      list_refs: ['read', 'select id, target_id, state from watcher_links__refs order by id', [], [['text', false], ['text', true], ['text', false]]],
      list_mirrors: ['read', 'select id, target_id from watcher_links__mirror order by id', [], [['text', false], ['text', true]]],
      detach_refs: ['write', 'update watcher_links__refs set target_id = null where target_id = ?1', [['text', false]], []],
      detach_mirror: ['write', 'update watcher_links__mirror set target_id = null where target_id = ?1', [['text', false]], []],
    },
    operations: [['bind', 'write'], ['inspect', 'read']],
    onDelete: [{entity: 'demo.item', statements: ['detach_refs', 'detach_mirror']}],
  });
  // A refused plugin's onDelete handler never registers and does not block others.
  const refusedDir = join(f.packages, 'refused-watcher');
  await writePackage(refusedDir, 'refused-watcher', [], {
    adopts: ['no_such_table'],
    statements: {noop: ['write', 'delete from note_pages where id = ?1', [['text', false]], []]},
    operations: [],
    onDelete: [{entity: 'demo.item', statements: ['noop']}],
  });
  let app = await start(t, f);
  assert.equal(app.store.pluginSchema('owner-items')?.kind, 'ready');
  assert.equal(app.store.pluginSchema('watcher-links')?.kind, 'ready');
  assert.equal(refusedCode(app.store.pluginSchema('refused-watcher')), 'plugin_data_adoption_missing');
  await app.run('put_item', {id: 'i1'}, 'p1', 'owner-items');
  await app.run('put_item', {id: 'i2'}, 'p2', 'owner-items');
  await app.run('bind', {id: 'b1', target: 'i1'}, 'b1', 'watcher-links');
  await app.run('bind', {id: 'b2', target: 'i2'}, 'b2', 'watcher-links');
  // A read operation cannot trigger delete notifications.
  await assert.rejects(app.run('read_notify', {id: 'i1'}, undefined, 'owner-items'), code('plugin_data_statement_unavailable'));
  // Deleting i1 notifies watcher-links in the same transaction, fires its trigger, and restores owner-items's policy.
  assert.deepEqual(json(await app.run('delete_item', {id: 'i1'}, 'd1', 'owner-items')), {notified: 2, remaining: ['i2']});
  assert.deepEqual(json(await app.run('inspect', {}, undefined, 'watcher-links')), {
    refs: [{id: 'b1', target: null, state: 'missing'}, {id: 'b2', target: 'i2', state: 'active'}],
    mirrors: [{id: 'b1', target: null}, {id: 'b2', target: 'i2'}],
  });
  await app.close();
  await rm(refusedDir, {recursive: true, force: true});

  // A subscriber attempting to touch another owner's table is denied and rolls back the caller's delete atomically.
  const rogueDir = join(f.packages, 'z-rogue-watcher');
  await writePackage(rogueDir, 'z-rogue-watcher', ['create table z_rogue_watcher__log (id text primary key);'], {
    statements: {bad: ['write', 'delete from owner_items__items where id = ?1', [['text', false]], []]},
    operations: [],
    onDelete: [{entity: 'demo.item', statements: ['bad']}],
  });
  app = await start(t, f);
  await assert.rejects(app.run('delete_item', {id: 'i2'}, 'd2', 'owner-items'), code('plugin_data_denied', 'rolledBack'));
  assert.deepEqual((await app.store.query(sql => sql.all('select id from owner_items__items order by id'))).map(row => row.id), ['i2'], 'caller delete rolled back');
  assert.deepEqual(json(await app.run('inspect', {}, undefined, 'watcher-links')), {
    refs: [{id: 'b1', target: null, state: 'missing'}, {id: 'b2', target: 'i2', state: 'active'}],
    mirrors: [{id: 'b1', target: null}, {id: 'b2', target: 'i2'}],
  }, 'earlier subscriber writes also rolled back');
  await app.close();

  // A subscriber SQL failure (trigger RAISE / constraint) likewise rolls back the whole transaction.
  await writePackage(rogueDir, 'z-rogue-watcher', [
    'create table z_rogue_watcher__log (id text primary key);',
    "create trigger z_rogue_watcher__fail before insert on z_rogue_watcher__log begin select raise(abort, 'refused_by_subscriber'); end;",
  ], {
    statements: {fail_insert: ['write', 'insert into z_rogue_watcher__log (id) values (?1)', [['text', false]], []]},
    operations: [],
    onDelete: [{entity: 'demo.item', statements: ['fail_insert']}],
  });
  app = await start(t, f);
  await assert.rejects(app.run('delete_item', {id: 'i2'}, 'd3', 'owner-items'), code('plugin_data_delete_notification_failed', 'rolledBack'));
  assert.deepEqual((await app.store.query(sql => sql.all('select id from owner_items__items order by id'))).map(row => row.id), ['i2']);
  assert.deepEqual(json(await app.run('inspect', {}, undefined, 'watcher-links')), {
    refs: [{id: 'b1', target: null, state: 'missing'}, {id: 'b2', target: 'i2', state: 'active'}],
    mirrors: [{id: 'b1', target: null}, {id: 'b2', target: 'i2'}],
  });
  await app.close();
  await rm(rogueDir, {recursive: true, force: true});

  // A Core transaction notifies ready plugins directly and refuses calls outside a transaction.
  app = await start(t, f);
  await app.store.query(async db => {
    await assert.rejects(notifyDeleteListeners(db, 'demo.item', 'i2'), code('plugin_data_transaction_required'));
    await db.exec('begin immediate');
    try {
      assert.equal(await notifyDeleteListeners(db, 'demo.item', 'i2'), 2n);
      await db.exec('commit');
    } catch (cause) {if (db.inTransaction) await db.exec('rollback'); throw cause;}
  });
  await app.close();
  // Cold reopen preserves the detached state.
  app = await start(t, f);
  assert.deepEqual(json(await app.run('inspect', {}, undefined, 'watcher-links')), {
    refs: [{id: 'b1', target: null, state: 'missing'}, {id: 'b2', target: null, state: 'missing'}],
    mirrors: [{id: 'b1', target: null}, {id: 'b2', target: null}],
  });
  await app.close();
});

test('Core hostTriggers cascade through internal Core views and secondary Core triggers without granting direct plugin reads', async t => {
  const f = await fixture(t);
  await mkdir(f.packages, {recursive: true});
  let app = await start(t, f);
  await app.core(`
    create table legacy_items (id text primary key, title text not null);
    create table core_mirror (id text primary key, folded text not null);
    create table core_mirror_log (id text not null);
    create view core_mirror_values as
      with recursive tree(id, folded) as (select id, lower(title) from legacy_items)
      select id, folded from tree;
    create trigger core_mirror_after_insert after insert on core_mirror begin
      insert into core_mirror_log(id) values (new.id);
    end;
    create trigger legacy_items_sync after insert on legacy_items begin
      insert into core_mirror(id, folded) select id, folded from core_mirror_values where id = new.id;
    end;
  `);
  await app.close();

  const backend = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async put({payload, write}) {await write('put', [text(payload.id), text(payload.title)]); return payload.id;},
  async peek_view({read}) {return (await read('peek_view')).length;},
  async peek_table({read}) {return (await read('peek_table')).length;},
  async steal_via_cte({write}) {await write('steal_via_cte'); return null;},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
  await writePackage(join(f.packages, 'sample-cascade'), 'sample-cascade', [], {
    adopts: ['legacy_items'],
    backend,
    statements: {
      put: ['write', 'insert into legacy_items (id, title) values (?1, ?2)', [['text', false], ['text', false]], []],
      peek_view: ['read', 'select id from core_mirror_values', [], [['text', false]]],
      peek_table: ['read', 'select id from core_mirror_log', [], [['text', false]]],
      steal_via_cte: ['write', 'with tree as (select id from core_mirror_log) insert into legacy_items(id, title) select id, id from tree', [], []],
    },
    operations: [['put', 'write'], ['peek_view', 'read'], ['peek_table', 'read'], ['steal_via_cte', 'write']],
  });

  app = await start(t, f);
  const status = app.store.pluginSchema('sample-cascade');
  assert.equal(status?.kind, 'ready');
  assert.deepEqual(status.hostTriggers, ['core_mirror_after_insert', 'core_mirror_values', 'legacy_items_sync']);
  assert.deepEqual(status.hostCtes, ['tree']);
  assert.equal(json(await app.run('put', {id: 'x1', title: 'Hello'}, 'r1', 'sample-cascade')), 'x1');
  assert.deepEqual(await app.store.query(sql => sql.all('select id, folded from core_mirror')), [{id: 'x1', folded: 'hello'}]);
  assert.deepEqual(await app.store.query(sql => sql.all('select id from core_mirror_log')), [{id: 'x1'}]);
  // Direct plugin reads on internal Core objects AND forged CTE writes remain denied.
  await assert.rejects(app.run('peek_view', {}, undefined, 'sample-cascade'), code('plugin_data_denied'));
  await assert.rejects(app.run('peek_table', {}, undefined, 'sample-cascade'), code('plugin_data_denied'));
  await assert.rejects(app.run('steal_via_cte', {}, 'r-steal', 'sample-cascade'), code('plugin_data_denied'));
  await app.close();
});
