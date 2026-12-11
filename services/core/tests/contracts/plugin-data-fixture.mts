/** Synthetic version 3 packages and one application run for the plugin data
 * contracts. Core holds no code for these plugins. */
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {TestContext} from 'node:test';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import type {PluginSchemaStatus} from '../../src/plugin-data/migrations.mts';

/** A plugin Core has never seen, built here so Core holds no code for it. */
export const sdk = pathToFileURL(createRequire(import.meta.url).resolve('@research-assistant/workbench-backend-sdk/plugin-backend')).href;
export const BACKEND = `#!/usr/bin/env node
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
export const LINKS = {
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
export const MIGRATIONS = [
  'create table sample_notes__notes (id text primary key, body text not null, revision integer not null check (revision >= 1));',
  'alter table sample_notes__notes add column archived integer not null default 0;\ncreate index sample_notes__notes_archived on sample_notes__notes (archived);',
];
export const STATEMENTS = {
  list: ['read', 'select id, body, revision from sample_notes__notes order by id', [], [['text', false], ['text', false], ['integer', false]]],
  revision: ['read', 'select revision from sample_notes__notes where id = ?1', [['text', false]], [['integer', false]]],
  insert: ['write', 'insert into sample_notes__notes (id, body, revision) values (?1, ?2, ?3)', [['text', false], ['text', false], ['integer', false]], []],
  update: ['write', 'update sample_notes__notes set body = ?2, revision = ?3 where id = ?1', [['text', false], ['text', false], ['integer', false]], []],
  peek_core: ['read', 'select version from schema_migrations', [], [['integer', false]]],
  erase_core: ['write', 'delete from note_pages', [], []],
  legacy_list: ['read', 'select body from legacy_notes order by id', [], [['text', false]]],
} as const;
export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export const fields = (list: readonly (readonly [string, boolean])[]) => list.map(([dataType, nullable]) => ({dataType, nullable}));

export type Statement = readonly [string, string, readonly (readonly [string, boolean])[], readonly (readonly [string, boolean])[]];
export interface PackageOptions {
  readonly adopts?: readonly string[]; readonly foreignKeyTargets?: readonly string[]; readonly triggers?: readonly string[];
  readonly views?: readonly string[]; readonly reads?: readonly string[];
  readonly onDelete?: readonly {readonly entity: string; readonly statements: readonly string[]}[];
  readonly participants?: readonly string[];
  /** The manifest's `agent` section, copied as declared. */
  readonly agent?: Readonly<Record<string, unknown>>;
  /** Replaces the sample backend with its statements and operations. */
  readonly backend?: string; readonly statements?: Readonly<Record<string, Statement>>; readonly operations?: readonly (readonly [string, 'read' | 'write', 'exact-json'?])[];
  readonly backendProtocolVersion?: 1 | 2;
  /** The capability this package provides; operations are declared under it. */
  readonly capability?: string;
  /** When true, pack declared SQL statements into one `data/statements.bundle.json`. */
  readonly bundleStatements?: boolean;
}
export async function writePackage(directory: string, id: string, migrations: readonly string[], options: PackageOptions = {}): Promise<void> {
  const backend = options.backend ?? BACKEND, statements = options.statements ?? STATEMENTS;
  const operations = options.operations ?? [['list_notes', 'read'], ['put_note', 'write'], ['peek_core', 'read'], ['write_in_read', 'read'], ['erase_core', 'write'],
    ['crash', 'write'], ['stall', 'write'], ['list_legacy', 'read']] as const;
  const files: Record<string, string> = {'backend/main.mjs': backend};
  migrations.forEach((sql, index) => {files[`data/${String(index + 1).padStart(4, '0')}.sql`] = sql;});
  let statementsBundle: {readonly path: string; readonly sha256: string} | undefined;
  if (options.bundleStatements) {
    const bundleText = JSON.stringify({
      formatVersion: 1,
      statements: Object.fromEntries(Object.entries(statements).map(([name, [, sql]]) => [name, sql])),
    }) + '\n';
    files['data/statements.bundle.json'] = bundleText;
    statementsBundle = {path: 'data/statements.bundle.json', sha256: sha(bundleText)};
  } else {
    for (const [name, [, sql]] of Object.entries(statements)) files[`data/${name}.sql`] = sql;
  }
  const manifest = {formatVersion: 3, id, version: '1.0.0', apiVersion: 1, dependencies: {required: [], optional: []},
    provides: [{id: options.capability ?? 'sample.storage', version: 1}], consumes: {required: [], optional: []},
    backend: {protocolVersion: options.backendProtocolVersion ?? 1, entry: 'backend/main.mjs'},
    ...(options.agent === undefined ? {} : {agent: options.agent}),
    data: {
      adopts: options.adopts ?? [], foreignKeyTargets: options.foreignKeyTargets ?? [], triggers: options.triggers ?? [], views: options.views ?? [], reads: options.reads ?? [],
      ...(options.onDelete === undefined ? {} : {onDelete: options.onDelete}),
      ...(options.participants === undefined ? {} : {participants: options.participants}),
      migrations: migrations.map((sql, index) => ({version: index + 1, path: `data/${String(index + 1).padStart(4, '0')}.sql`, sha256: sha(sql)})),
      ...(statementsBundle === undefined ? {} : {statementsBundle}),
      statements: Object.entries(statements).map(([name, [access, sql, parameters, columns]]) =>
        ({id: name, ...(statementsBundle === undefined ? {path: `data/${name}.sql`} : {}), sha256: sha(sql), access, parameters: fields(parameters), columns: fields(columns)})),
      operations: operations.map(([name, access, encoding]) => ({name, capability: options.capability ?? 'sample.storage', access, ...(encoding === undefined ? {} : {encoding})})),
    }};
  files['manifest.json'] = JSON.stringify(manifest);
  for (const [name, text] of Object.entries(files)) {await mkdir(join(directory, dirname(name)), {recursive: true}); await writeFile(join(directory, name), text);}
  await chmod(join(directory, 'backend/main.mjs'), 0o755);
}

export interface Fixture {readonly root: string; readonly packages: string; readonly data: string; readonly closers: (() => Promise<void>)[]}
export async function fixture(t: TestContext): Promise<Fixture> {
  const parent = resolve('.tmp/plugin-data'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-')), closers: (() => Promise<void>)[] = [];
  // Every run closes its database before the files are removed.
  t.after(async () => {for (const close of closers.reverse()) await close(); await rm(root, {recursive: true, force: true});});
  return {root, packages: join(root, 'packages'), data: join(root, 'data'), closers};
}
/** One application run: the selected packages, migrated, then served. */
export async function start(t: TestContext, f: Fixture, deadlineMs = 5_000, options: ConstructorParameters<typeof PluginDataService>[1] = {}) {
  const runtime = await openNoteProjectionRuntime();
  const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog, {deadlineMs, ...options});
  const listing = await catalog.discover();
  const pluginData = (await Promise.all(listing.packages.map(item => service.declaration(item.packageKey)))).filter(item => item !== undefined);
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData}));
  service.attach(store);
  let closed = false;
  const close = async () => {if (closed) return; closed = true; await service.shutdown(); await store.sharedAgentConnection().close(); await catalog[Symbol.asyncDispose](); runtime.close();};
  f.closers.push(close);
  const key = (id: string) => listing.packages.find(item => (item.manifest as {id: string}).id === id)!.packageKey;
  const run = (operation: string, payload: JsonValue = {}, requestId?: string, id = 'sample-notes', capability = 'sample.storage', valueFormat?: 'exact-json') =>
    service.run({packageKey: key(id), capability, operation, payload, ...(requestId === undefined ? {} : {requestId}), ...(valueFormat === undefined ? {} : {valueFormat})});
  /** SQL of Core itself, outside any plugin's turn. */
  const core = (sql: string) => store.query(query => query.exec(sql));
  return {store, service, run, core, close, catalog, packages: listing.packages};
}
export const json = (value: unknown) => JSON.parse(Buffer.from(encodeJsonValue(value as JsonValue)).toString());
/** The refusal code of a plugin's schema, for assertions. */
export const refusedCode = (status: PluginSchemaStatus | undefined): string | undefined => status?.kind === 'refused' ? status.error.code : undefined;
export const code = (expected: string, outcome?: string) => (cause: unknown) => {
  assert.ok(cause instanceof PluginDataError, String(cause)); assert.equal(cause.code, expected);
  if (outcome !== undefined) assert.equal(cause.outcome, outcome); return true;
};

/** Legacy tables with triggers of both owners, and a Core view to read. */
export const LEGACY_SCHEMA = `create table legacy_notes (id text primary key, body text not null, project_id text references research_projects(id) on delete cascade);
create table legacy_tags (note_id text not null references legacy_notes(id) on delete cascade, tag text not null);
create table gc_registry (note_id text primary key);
create trigger legacy_gc after insert on legacy_notes begin insert into gc_registry values (new.id); end;
create trigger legacy_trim after delete on legacy_notes begin delete from legacy_tags where note_id = old.id; end;
create trigger legacy_tags_trim after delete on legacy_tags when not exists (select 1 from legacy_tags where note_id = old.note_id)
  begin update legacy_notes set body = body where id = old.note_id; end;
create view legacy_open as select id from legacy_notes where body <> '';
create view core_open_notes as select id, title from note_pages where status = 'active';`;
export const LEGACY = {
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

