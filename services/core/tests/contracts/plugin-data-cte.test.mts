import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {cteNames} from '../../src/storage/plugin-sql-ctes.mts';
import {fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

/** SQLite reports the name of a common table expression where it otherwise names
 * the trigger or view whose SQL is running. These contracts pin both sides of
 * that: a plugin's expressions are its own SQL, and none may take the name of a
 * Core object whose SQL runs with Core's privilege. */

const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async run_read({payload, read}) {
    try {return {rows: (await read(payload.statement, (payload.args ?? []).map(value => ({kind: 'text', value})))).map(row => row.map(value => value.value))};}
    catch (cause) {return {code: cause.code};}
  },
  async run_write({payload, write}) {
    try {return {changed: Number(await write(payload.statement, (payload.args ?? []).map(value => ({kind: 'text', value}))))};}
    catch (cause) {return {code: cause.code};}
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const STATEMENTS = {
  cte_own: ['read', 'with picked as (select id, value from sample_cte__rows) select value from picked where id = ?1', [['text', false]], [['text', false]]],
  cte_view: ['read', 'with open as (select id, title from core_open_notes) select title from open where id = ?1', [['text', false]], [['text', false]]],
  cte_shadow_view: ['read', 'with core_open_notes as (select id, title from note_pages) select title from core_open_notes where id = ?1', [['text', false]], [['text', false]]],
  cte_core_table: ['read', 'with lifted as (select secret from secret_table) select secret from lifted', [], [['text', false]]],
  cte_view_base_table: ['read', 'with lifted as (select id from note_pages) select id from lifted', [], [['text', false]]],
  cte_unclosed: ['read', 'with lifted as (select secret from secret_table', [], [['text', false]]],
  rows_all: ['read', 'select id, value from sample_cte__rows order by id', [], [['text', false], ['text', false]]],
  copy_rows: ['read', 'select value from sample_cte__copy order by rowid', [], [['text', false]]],
  cte_trigger_echo: ['write', 'insert into sample_cte__rows (id, value) values (?1, ?2)', [['text', false], ['text', false]], []],
  cte_host_write: ['write', "with source as (select ?1 as id) insert into legacy_rows (id, body) select id, 'via expression' from source", [['text', false]], []],
  cte_shadow_host_cte: ['write', "with recent as (select 'x' as id) insert into legacy_rows (id, body) select id, 'shadow' from recent", [], []],
  cte_shadow_trigger: ['write', "with legacy_core_gc as (select id from secret_table) insert into sample_cte__rows (id, value) select id, 'copied' from legacy_core_gc", [], []],
  cte_named_own_object: ['write', 'with sample_cte__echo as (select ?1 as value) insert into sample_cte__copy select value from sample_cte__echo', [['text', false]], []],
} as const;
const OPERATIONS = [['run_read', 'read'], ['run_write', 'write']] as const;

/** Legacy tables with a Core trigger whose body uses a common table expression
 * over a Core table, and a Core view the plugin declares. */
const LEGACY = `create table legacy_rows (id text primary key, body text not null);
create table legacy_audit (id text primary key);
create table secret_table (id text primary key, secret text not null);
create trigger legacy_core_gc after insert on legacy_rows begin insert into legacy_audit select id from (with recent as (select id from secret_table where id = new.id) select id from recent); end;
create view core_open_notes as select id, title from note_pages where status = 'active';`;

test('the scanner names the common table expressions of a SQL text and refuses what it cannot read', () => {
  const sorted = (value: readonly string[] | null) => value === null ? null : [...value].sort();
  assert.deepEqual(sorted(cteNames('select 1')), []);
  assert.deepEqual(sorted(cteNames('with k as (select 1) select * from k')), ['k']);
  assert.deepEqual(sorted(cteNames('WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt LIMIT 3) SELECT x FROM cnt')), ['cnt']);
  assert.deepEqual(sorted(cteNames('with a as (select 1), "B"(c) as not materialized (select 2), d as materialized (select 3) select * from a, b, d')), ['a', 'b', 'd']);
  assert.deepEqual(sorted(cteNames('select * from (with x as (select 1) select * from x) join (with y as (select 2) select * from y)')), ['x', 'y']);
  assert.deepEqual(sorted(cteNames('with "Core_Tags_V1" as (select 1) select * from core_tags_v1')), ['core_tags_v1']);
  assert.deepEqual(sorted(cteNames('with a as (with inner as (select 1) select * from inner) select * from a')), ['a', 'inner']);
  assert.deepEqual(sorted(cteNames('update t set a = 1 where b in (with recent as (select id from u) select id from recent)')), ['recent']);
  // Words inside comments and literals are not clauses.
  assert.deepEqual(sorted(cteNames("-- with fake as (select 1)\n/* with other ( */ select 'with lifted as (select)', \"with q as\", [with r], `with s as`")), []);
  assert.deepEqual(sorted(cteNames("select x'deadbeef', X'00ff', 0x1F, 1.5e+3, :name, @a, $t, ?5 from t")), []);
  assert.deepEqual(sorted(cteNames("select * from t where note like '%with a as (%'")), []);
  // A clause outside the understood grammar is reported, never guessed.
  assert.equal(cteNames('with lifted as (select 1'), null);
  assert.equal(cteNames('with k select 1'), null);
  assert.equal(cteNames('with (x) as (select 1) select 1'), null);
  assert.equal(cteNames('with k as materialized select 1'), null);
});

test("a plugin's common table expressions are its own SQL and cannot take the name of a Core object", async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-cte'), 'sample-cte', [
    'create table sample_cte__rows (id text primary key, value text not null);',
    `create table sample_cte__copy (value text not null);`,
    `create trigger sample_cte__echo after insert on sample_cte__rows begin insert into sample_cte__copy select value from (with incoming as (select new.value as value) select value from incoming); end;`,
  ], {
    // A trigger on the plugin's own prefixed table is its own without a declaration.
    adopts: ['legacy_rows'], reads: ['core_open_notes'],
    backend: BACKEND, statements: STATEMENTS, operations: OPERATIONS,
  });
  let app = await start(t, f);
  await app.store.query(sql => sql.exec(LEGACY));
  await app.core("insert into note_pages (id, title, status, created_at, updated_at) values ('n1', 'Open', 'active', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'), ('n2', 'Hidden', 'trashed', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')");
  await app.core("insert into secret_table values ('s1', 'top-secret')");
  await app.close();

  app = await start(t, f, 15_000);
  const status = app.store.pluginSchema('sample-cte');
  assert.equal(status?.kind, 'ready', status?.kind === 'refused' ? `${status.error.code}: ${JSON.stringify(status.error.details)}` : 'ready');
  const read = async (statement: string, args: readonly string[] = []): Promise<{readonly rows?: unknown; readonly code?: string}> =>
    json(await app.run('run_read', {statement, args}, undefined, 'sample-cte'));
  const write = async (statement: string, args: readonly string[] = [], requestId = `w-${statement}`): Promise<{readonly changed?: number; readonly code?: string}> =>
    json(await app.run('run_write', {statement, args}, requestId, 'sample-cte'));
  const rows = async (statement: string, args: readonly string[] = []): Promise<unknown> => (await read(statement, args)).rows;
  const changed = async (statement: string, args: readonly string[] = []): Promise<unknown> => (await write(statement, args)).changed;
  const core = async (sql: string): Promise<unknown> => app.store.query(query => query.all(sql));
  const denied = 'plugin_data_denied';

  // 1. The plugin's expressions, its own trigger's expression, and a declared Core view.
  assert.equal(await changed('cte_trigger_echo', ['a', 'alpha']), 1);
  assert.deepEqual(await rows('copy_rows'), [['alpha']], JSON.stringify(await read('copy_rows')));
  assert.deepEqual(await rows('cte_own', ['a']), [['alpha']]);
  assert.deepEqual(await rows('cte_view', ['n1']), [['Open']]);
  assert.deepEqual(await rows('cte_view', ['n2']), [], 'the view keeps its own filter');
  assert.equal(await changed('cte_named_own_object', ['own']), 1);

  // 2. Core's trigger on the plugin's table runs its own expression over a Core table.
  assert.equal(await changed('cte_host_write', ['s1']), 1);
  assert.deepEqual(await core('select id from legacy_audit'), [{id: 's1'}]);

  // 3. An expression named after a Core view, a Core trigger or Core's own expression is refused,
  //    and so is a Core table reached through any expression.
  assert.deepEqual(await read('cte_shadow_view', ['n1']), {code: denied});
  assert.deepEqual(await write('cte_shadow_trigger'), {code: denied});
  assert.deepEqual(await write('cte_shadow_host_cte'), {code: denied});
  assert.deepEqual(await read('cte_core_table'), {code: denied});
  assert.deepEqual(await read('cte_view_base_table'), {code: denied});
  assert.deepEqual(await read('cte_unclosed'), {code: denied});

  // 4. Nothing of the refused statements remains, and a read operation still cannot write.
  assert.deepEqual(await rows('rows_all'), [['a', 'alpha']]);
  assert.deepEqual(await rows('copy_rows'), [['alpha'], ['own']]);
  assert.deepEqual(await core('select id, body from legacy_rows order by id'), [{id: 's1', body: 'via expression'}]);
  assert.deepEqual(await core('select id from legacy_audit'), [{id: 's1'}]);
  assert.deepEqual(await read('cte_trigger_echo', ['b', 'beta']), {code: 'plugin_data_statement_unavailable'}, 'a read operation still cannot write');
});
