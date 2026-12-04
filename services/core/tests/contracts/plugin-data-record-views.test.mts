// Migration 244 publishes the remaining Core-owned read-only views, and two
// generic participant actions let a plugin publish files it generated and read
// the application version. The views are opt-in per package like those of
// migration 243; Core base tables stay closed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {code, fixture, json, sdk, start, writePackage, type Statement} from './plugin-data-fixture.mts';

const NOTE_VIEWS = ['core_note_pages_v1', 'core_note_blocks_v1', 'core_note_links_v1', 'core_note_page_tags_v1', 'core_project_note_pages_v1',
  'core_project_reading_notes_v1', 'core_note_revisions_v1', 'core_note_block_assets_v1', 'core_note_revision_assets_v1', 'core_reading_note_tags_v1'] as const;
const RUN_VIEWS = ['core_ai_runs_v1', 'core_ai_scope_items_v1', 'core_ai_run_stages_v1', 'core_ai_evidence_bundles_v1', 'core_ai_candidates_v1',
  'core_ai_candidate_revisions_v1', 'core_ai_candidate_summary_versions_v1'] as const;
const VIEWS = [...NOTE_VIEWS, ...RUN_VIEWS] as const;
/** The first column of each view, for a statement that reads every view. (`count(*)` of a
 * Core view is denied to a plugin: SQLite flattens it into a read of the base table.) */
const FIRST = {
  core_note_pages_v1: 'id', core_note_blocks_v1: 'id', core_note_links_v1: 'id', core_note_page_tags_v1: 'page_id',
  core_project_note_pages_v1: 'project_id', core_project_reading_notes_v1: 'project_id', core_note_revisions_v1: 'id',
  core_note_block_assets_v1: 'block_id', core_note_revision_assets_v1: 'revision_id', core_reading_note_tags_v1: 'block_id',
  core_ai_runs_v1: 'id', core_ai_scope_items_v1: 'id', core_ai_run_stages_v1: 'id', core_ai_evidence_bundles_v1: 'id',
  core_ai_candidates_v1: 'id', core_ai_candidate_revisions_v1: 'id', core_ai_candidate_summary_versions_v1: 'id',
} as const;
// One view of each family stays undeclared, so the opt-in rule is observed and not assumed.
const UNDECLARED = ['core_note_revision_assets_v1', 'core_ai_candidates_v1'] as const;

const STATEMENTS: Record<string, Statement> = {
  page_version: ['read', 'select id, schema_version from core_note_pages_v1 order by id', [], [['text', false], ['integer', true]]],
  run_rows: ['read', 'select id, task_kind, user_goal from core_ai_runs_v1 order by id', [], [['text', false], ['text', false], ['text', false]]],
  base_links: ['read', 'select id as v from note_links', [], [['text', false]]],
};
for (const view of VIEWS) STATEMENTS[`count_${view}`] = ['read', `select ${FIRST[view]} as v from ${view}`, [], [['text', true]]];
for (const view of UNDECLARED) STATEMENTS[`undeclared_${view}`] = ['read', `select ${FIRST[view]} as v from ${view}`, [], [['text', true]]];

const COUNTS = VIEWS.filter(view => !(UNDECLARED as readonly string[]).includes(view)).map(view => `count_${view}`);
const BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async view_counts({read}) {
    const counts = {};
    for (const statement of ${JSON.stringify(COUNTS)}) counts[statement] = (await read(statement)).length;
    return counts;
  },
  async page_version({read}) {return (await read('page_version')).map(([id, version]) => ({id: id.value, version: version.value === null ? null : Number(version.value)}));},
  async run_rows({read}) {return (await read('run_rows')).map(([id, kind, goal]) => ({id: id.value, kind: kind.value, goal: goal.value}));},
  async undeclared_view({payload, read}) {await read(\`undeclared_\${payload.view}\`); return null;},
  async base_table({read}) {await read('base_links'); return null;},
  async create_page({payload, callParticipant}) {
    return callParticipant('core.notes', 'createPage', {title: payload.title, blocks: [{blockType: 'paragraph', plainText: payload.text}]});
  },
  async publish({payload, callParticipant}) {return callParticipant('core.external-files', 'publishGeneratedDirectory', payload.request);},
  async version({callParticipant}) {return callParticipant('core.os', 'applicationVersion');},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const ID = 'sample-records';
type Payload = Parameters<Parameters<typeof start> extends never ? never : Awaited<ReturnType<typeof start>>['run']>[1];
const run = (app: Awaited<ReturnType<typeof start>>, operation: string, request: object = {}) => {
  const payload = request as unknown as Payload;
  return app.run(operation, payload, undefined, ID);
};
const at = '2026-12-04T00:00:00.000Z';

test('Migration 244 views read the Core records beside a plugin\'s own tables, only when the package declares them', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, ['create table sample_records__items (id text primary key);'], {
    reads: VIEWS.filter(view => !(UNDECLARED as readonly string[]).includes(view)),
    participants: ['core.notes', 'core.external-files', 'core.os'],
    backend: BACKEND, statements: STATEMENTS,
    operations: [['view_counts', 'read'], ['page_version', 'read'], ['run_rows', 'read'], ['undeclared_view', 'read'], ['base_table', 'read'],
      ['create_page', 'write'], ['publish', 'read'], ['version', 'read']],
  });
  const app = await start(t, f, 15_000);

  // 1. Before any record exists every view answers; a view is queryable, not a dead name.
  const empty = json(await run(app, 'view_counts'));
  assert.deepEqual(Object.keys(empty).sort(), [...COUNTS].sort());
  assert.ok(Object.values(empty).every(count => count === 0), JSON.stringify(empty));

  // 2. Core records written by Core itself: a note page through the participant, and run rows through Core SQL.
  const page = json(await app.run('create_page', {title: 'Record View Note', text: 'One block.'}, 'req-page-1', ID)) as {id: string};
  await app.core(`insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('run-1','matrix_synthesis','failed','fixture-generation','synthetic-model','v1','v1',1,'A goal','${'0'.repeat(64)}',0,1000,1000,1000,'${at}','${at}')`);
  await app.core(`insert into ai_evidence_bundles(id,run_id,scope_hash,retrieval_config_version,validation_status,created_at) values('bundle-1','run-1','${'0'.repeat(64)}','v1','valid','${at}')`);
  await app.core('insert into sample_records__items(id) values(\'plugin-1\')');

  const counts = json(await run(app, 'view_counts')) as Record<string, number>;
  assert.equal(counts.count_core_note_pages_v1, 1);
  assert.ok((counts.count_core_note_blocks_v1 ?? 0) >= 1, 'the page block is visible');
  assert.equal(counts.count_core_note_links_v1, 0);
  assert.equal(counts.count_core_note_revisions_v1, 0, 'a page that was never edited has no revision');
  assert.equal(counts.count_core_ai_runs_v1, 1);
  assert.equal(counts.count_core_ai_evidence_bundles_v1, 1);
  assert.equal(counts.count_core_ai_candidate_revisions_v1, 0);
  // The two redefined views keep their columns and gain the schema version.
  assert.deepEqual(json(await run(app, 'page_version')), [{id: page.id, version: 1}]);
  assert.deepEqual(json(await run(app, 'run_rows')), [{id: 'run-1', kind: 'matrix_synthesis', goal: 'A goal'}]);

  // 3. An undeclared view and a Core base table stay closed to the same package.
  for (const view of UNDECLARED) await assert.rejects(() => run(app, 'undeclared_view', {view}), code('plugin_data_denied'));
  await assert.rejects(() => run(app, 'base_table'), code('plugin_data_denied'));
});

test('A plugin publishes generated files as one new directory, or as nothing', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, ID), ID, ['create table sample_records__items (id text primary key);'], {
    participants: ['core.external-files', 'core.os'], backend: BACKEND, statements: STATEMENTS,
    operations: [['publish', 'read'], ['version', 'read']],
  });
  const app = await start(t, f, 15_000);
  const target = join(f.root, 'publish-target');
  await mkdir(target);
  const entries = async () => (await readdir(target)).sort();
  const request = (overrides: Record<string, unknown> = {}) => ({
    targetDirectory: target, directoryName: 'published-1', files: [{name: 'manifest.json', text: '{"x":1}'}, {name: 'readme.md', text: 'hello'}], ...overrides,
  });

  // 1. Both files, in one directory that was not there before, and no temporary directory beside it.
  assert.deepEqual(json(await run(app, 'publish', {request: request()})), {directoryPath: join(target, 'published-1'), fileCount: 2, byteSize: 12});
  assert.deepEqual(await readFile(join(target, 'published-1', 'manifest.json'), 'utf8'), '{"x":1}');
  assert.deepEqual(await readFile(join(target, 'published-1', 'readme.md'), 'utf8'), 'hello');
  assert.deepEqual(await entries(), ['published-1']);

  // 2. An existing directory of that name is never replaced.
  await assert.rejects(() => run(app, 'publish', {request: request()}), code('file_conflict', 'rolledBack'));
  assert.deepEqual(await readFile(join(target, 'published-1', 'readme.md'), 'utf8'), 'hello');

  // 3. A missing target, the application's own data directory, a path in a name, a repeated name,
  //    a missing list and an unknown field are each refused before anything is written.
  const refused = async (overrides: Record<string, unknown>, expected: string) => {
    await assert.rejects(() => run(app, 'publish', {request: request(overrides)}), code(expected));
    assert.deepEqual(await entries(), ['published-1']);
  };
  await refused({targetDirectory: join(f.root, 'missing')}, 'not_found');
  await refused({targetDirectory: f.data}, 'unsafe_path');
  await refused({targetDirectory: 'relative/path'}, 'invalid_input');
  await refused({directoryName: 'a/b'}, 'invalid_input');
  await refused({directoryName: '..'}, 'invalid_input');
  await refused({files: [{name: '../escape', text: 'x'}]}, 'invalid_input');
  await refused({files: [{name: 'a', text: 'x'}, {name: 'a', text: 'y'}]}, 'invalid_input');
  await refused({files: []}, 'invalid_input');
  await refused({files: [{name: 'a', text: 1}]}, 'invalid_input');
  // A different name is a different directory.
  assert.equal((json(await run(app, 'publish', {request: request({directoryName: 'published-2', files: [{name: 'only.txt', text: 'second'}]})})) as {fileCount: number}).fileCount, 1);
  assert.deepEqual(await entries(), ['published-1', 'published-2']);

  // 4. The application version comes from Core, not from the package.
  const metadata = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {version: string};
  assert.deepEqual(json(await run(app, 'version')), {version: metadata.version});
});
