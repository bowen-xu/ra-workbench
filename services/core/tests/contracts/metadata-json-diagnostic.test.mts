import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../src/runtime/test-repository.mts';
import assert from 'node:assert/strict';
import {copyFile, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {CatalogResources} from '../../src/runtime-plugins/literature-catalog/data.mts';
import {MetadataResources} from '../../src/runtime-plugins/literature-metadata/resources.mts';
import {capture} from '../../src/runtime-plugins/literature-metadata/capture.mts';
import {MetadataFailure} from '../../src/runtime-plugins/literature-metadata/outcome.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';

test('metadata retains original codec categories, preconditions and typed SQL failures', async t => {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const root = await mkdtemp(join(temporary, 'metadata-codec-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const directory = join(root, 'literature_library');
  await mkdir(join(directory, 'data'), {recursive: true});
  await writeFile(join(directory, 'manifest.json'), '{"id":"literature_library","entry":"index.js","styles":[]}');
  await writeFile(join(directory, 'index.js'), 'export {};\n');
  const fixtures = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');
  for (const name of await readdir(fixtures)) {
    if (name.endsWith('.sql')) await copyFile(join(fixtures, name), join(directory, 'data', name));
  }
  const catalog = new RuntimePluginCatalog(root);
  t.after(() => catalog[Symbol.asyncDispose]());
  const selected = (await catalog.discover()).packages[0];
  assert.ok(selected);
  const resources = await MetadataResources.load(catalog, selected);
  const reads = await CatalogResources.load(catalog, selected);
  const db = await sqlite3.open(':memory:');
  t.after(() => db.close());
  await db.exec('create table metadata_candidates(id, draft_json, item_id, source_kind, source_reference, import_result_id, state)');
  const request = {kind: 'fieldsApply', candidateId: 'candidate', decisions: [], candidateTrust: 'reviewable'} as const;
  for (const [raw, diagnostic] of [
    ['{', 'metadata_candidate_json_Eof: line 1, column 1'],
    ['[true, @]', 'metadata_candidate_json_Syntax: line 1, column 8'],
    ['{}', 'metadata_candidate_json_Data: line 1, column 2'],
  ]) {
    assert.ok(raw !== undefined && diagnostic !== undefined);
    await db.exec('delete from metadata_candidates');
    await db.run("insert into metadata_candidates values('candidate',?1,'paper','doi',null,null,'pending')", [raw]);
    const changes = await db.get('select total_changes() as count', []);
    await assert.rejects(capture(db, resources, reads, request), error => {
      assert.ok(error instanceof MetadataFailure);
      assert.equal(error.phase, 'candidate-codec');
      assert.deepEqual(error.problem, {kind: 'connector', diagnostic});
      assert.deepEqual(error.outcome, {state: 'notStarted'});
      return true;
    });
    assert.deepEqual(await db.get('select total_changes() as count', []), changes);
  }
  await db.exec('update metadata_candidates set item_id=null');
  await assert.rejects(capture(db, resources, reads, request), error => {
    assert.ok(error instanceof MetadataFailure);
    assert.equal(error.problem.kind, 'domain');
    return true;
  });
  const unexpected = new Error('synthetic programmer failure');
  t.mock.method(resources, 'read', async () => {throw unexpected;});
  await assert.rejects(capture(db, resources, reads, request), error => error === unexpected);
  t.mock.restoreAll();
  await db.exec('drop table metadata_candidates');
  await assert.rejects(capture(db, resources, reads, request), error => {
    assert.ok(error instanceof MetadataFailure);
    assert.equal(error.problem.kind, 'data');
    assert.ok(error.problem.kind === 'data' && error.problem.diagnostic instanceof PluginDataError);
    return true;
  });
});
