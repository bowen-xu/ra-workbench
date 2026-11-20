import {borrowMutable} from '../model-contracts-original/fixture.mts';
/** All original catalog_writing_runtime_tests.rs helpers/cases; explicit independent-package gate retained. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {TestContext} from 'node:test';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {NativePreviewService} from '../../../../src/runtime-plugins/native/index.mts';
import {Binding} from '../../../../src/runtime-plugins/writing-projects/context.mts';
import {ContextCatalogReadError} from '../../../../src/agent/context-catalog.mts';
import {Error as ContextError} from '../../../../src/agent/context-session/error.mts';
import {searchCatalog} from '../../../../src/agent/context-session/index.mts';
import {fixed as uuid} from '../repository-catalog-original/fixture.mts';
import {database as migrated, raw, withDb, AppStore, TempDir, kind, type Connection} from './fixture.mts';
import {wire, failure} from './catalog-runtime-original.test.mts';
import {SQL} from './domain-runtime-original-resources.mts';
const requiresWriting = {skip: !process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES};
async function binding(): Promise<Binding> {const selected = process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES; assert.ok(selected, 'actual independent writing package collection'); const root = await fs.realpath(selected), temporary = fileURLToPath(new URL('../../../../../../.tmp/', import.meta.url)); assert.ok(root === temporary || root.startsWith(temporary + path.sep)); const catalog = new RuntimePluginCatalog(root), packages = await catalog.discover(); assert.equal(packages.packages.length, 1); return new Binding(new NativePreviewService(catalog), catalog, packages.packages[0]!.packageKey);}
async function database(t: TestContext) {const db = await migrated(t); await db.run(SQL['catalog_writing_runtime_tests.rs'][0]!); return db;}
async function manuscript(db: Connection, index: number): Promise<string> {const current = uuid(index + 1); await db.run(SQL['catalog_writing_runtime_tests.rs'][1]!, [current, `Synthetic Needle ${String(index).padStart(2, '0')}`, String(index).padStart(3, '0')]); for (const [name, kind] of [['main.tex', 'tex'], ['refs.bib', 'bib'], ['class.cls', 'style'], ['image.pdf', 'image'], ['data.txt', 'other']]) await db.run(SQL['catalog_writing_runtime_tests.rs'][2]!, [current, name!, kind!, 'a'.repeat(64)]); return current;}
test('actual_package_manuscript_directory_preserves_original_inventory_and_live_snapshot', requiresWriting, async t => {
  const selected = await binding(), resources = await selected.contextCatalogResources(), db = await database(t); for (let index = 0; index < 65; index += 1) await manuscript(db, index); await db.run(SQL['catalog_writing_runtime_tests.rs'][3]!, [uuid(65)]); const root = await TempDir.create(t), store = (await AppStore.forTest(db, path.join(root.path, 'objects'))).withoutStaticWritingContextSources().withNativeWritingContext(selected.clone()); assert.equal(store.writingResourceSource(), null); assert.equal(store.contextCatalogSource().searchManuscripts, null); const actual = await searchCatalog(store, 'Needle'); assert.equal(actual.length, 60);
  assert.deepEqual(actual.map(selection => {if (selection.resource.kind !== 'manuscript') assert.fail('manuscript'); return [selection.resource.resourceId, selection.label];}), Array.from({length: 60}, (_, i) => [uuid(64 - i), `Synthetic Needle ${String(63 - i).padStart(2, '0')}`])); const first = actual[0]!.resource; if (first.kind !== 'manuscript') assert.fail('manuscript'); assert.equal(first.newMemberAccess, 'readWrite'); assert.equal(first.groupAccess, 'readWrite'); assert.deepEqual(first.parts.map(part => part.label), ['class.cls', 'main.tex', 'refs.bib']); assert.ok(first.parts.every(part => part.selected && part.access === 'readWrite'));
  await withDb(store, async db => {await db.exec('BEGIN DEFERRED'); const current = uuid(64); await db.run(SQL['catalog_writing_runtime_tests.rs'][4]!, [current]); assert.equal((await resources.searchManuscripts(db, 'Needle'))[0]![0], uuid(63)); await db.run(SQL['catalog_writing_runtime_tests.rs'][5]!, [current, 'b'.repeat(64)]); assert.equal((await resources.listTextPaths(db, current)).includes('sections/intro.tex'), true); await db.exec('ROLLBACK'); assert.equal((await resources.listTextPaths(db, current)).includes('sections/intro.tex'), false);});
  for (const query of ['main.tex', 'image.pdf']) assert.deepEqual(await searchCatalog(store, query), actual); const manuscripts = (await searchCatalog(store, '')).filter(selection => selection.resource.kind === 'manuscript'); assert.deepEqual(manuscripts, actual); assert.deepEqual(await searchCatalog(store, 'unmatched'), []); await assert.rejects(searchCatalog(store, 'a'.repeat(513)), kind('InvalidInput'));
});
test('actual_package_manuscript_directory_retains_safe_data_diagnostics', requiresWriting, async t => {
  const selected = await binding(), resources = await selected.contextCatalogResources(), empty = await raw(t); let diagnostic; try {await resources.searchManuscripts(empty, 'Needle'); assert.fail('expected native diagnostic');} catch (cause) {assert.ok(cause instanceof ContextCatalogReadError); assert.equal(cause.kind, 'Native'); diagnostic = cause.original; assert.ok(diagnostic);} assert.equal(diagnostic.packageKey, selected.packageKey); assert.equal(diagnostic.resourceId, 'writing.projects.context-catalog'); assert.equal(diagnostic.resourceVersion, 1); assert.equal(diagnostic.phase, 'read'); assert.ok(diagnostic.sqliteCode !== null); assert.ok(diagnostic.sqliteExtendedCode !== null);
  const db = await database(t), current = await manuscript(db, 0); await db.run(SQL['catalog_writing_runtime_tests.rs'][6]!, [current]); let value; try {await resources.searchManuscripts(db, ''); assert.fail('expected native row error');} catch (cause) {value = wire(ContextError.fromCatalog(cause));} const encoded = Buffer.from(encodeCanonicalJsonValue(value)).toString(); assert.ok(encoded.includes(selected.packageKey)); assert.ok(encoded.includes('writing.projects.context-catalog')); assert.equal(encoded.includes('PRIVATE'), false);
});
test('actual_package_manuscript_directory_does_not_fall_back_after_selection_failure', requiresWriting, async t => {
  const selected = await binding(); borrowMutable(selected).packageKey = 'f'.repeat(64); const root = await TempDir.create(t), db = await database(t); await manuscript(db, 0); const store = (await AppStore.forTest(db, path.join(root.path, 'objects'))).withNativeWritingContext(selected.clone()); await assert.rejects(searchCatalog(store, '字'.repeat(171)), kind('InvalidInput')); const error = await failure(searchCatalog(store, 'Needle')); assert.equal(error.kind, 'NativeCatalogUnavailable'); assert.ok(error.detail !== null && typeof error.detail === 'object'); assert.equal(error.detail.packageKey, selected.packageKey); assert.equal(error.detail.phase, 'admission'); assert.ok(error.detail.code.length > 0); assert.ok(error.detail.safeCause.length > 0);
});

// Same Core bindings used by the original in-module regression tests.
export {binding};
