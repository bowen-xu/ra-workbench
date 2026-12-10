import {observeSql} from '../../../../src/storage/sql-authorizer.mts';
/** Catalog search tests for Core notes and manuscript directory bounds. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {searchCatalog} from '../../../../src/agent/context-session/index.mts';
import * as catalog from '../../../../src/agent/context-session/catalog.mts';
import {manuscriptCatalog} from './catalog-test-sources.mts';
import {fixed as uuid} from '../repository-catalog-original/fixture.mts';
import {database as migrated, AppStore, TempDir, withDb, writingSource, kind, type Connection} from './fixture.mts';
import {SQL} from './domain-runtime-original-resources.mts';
async function database(t: TestContext) {const db = await migrated(t); await db.run(SQL['catalog_domain_tests.rs'][0]!); return db;}
function manuscript(db: Connection, id: string, title: string, updated: string, status: string) {return db.run(SQL['catalog_domain_tests.rs'][1]!, [id, title, status, updated]);}
function file(db: Connection, id: string, path: string, kind: string) {return db.run(SQL['catalog_domain_tests.rs'][2]!, [id, path, kind, 'a'.repeat(64)]);}
test('search_catalog_uses_core_note_and_manuscript_bounds_order_and_parts', async t => {
  const db = await database(t); for (let index = 0; index <= 60; index += 1) {const time = String(index).padStart(3, '0'); await db.run(SQL['catalog_domain_tests.rs'][4]!, [uuid(0x2000 + index), `Needle note ${String(index).padStart(2, '0')}`, time]); await manuscript(db, uuid(0x3000 + index), `Needle manuscript ${String(index).padStart(2, '0')}`, time, 'active');}
  const pathMatch = uuid(0x3999); await manuscript(db, pathMatch, 'Path only', '100', 'active'); await manuscript(db, uuid(0x3998), 'Needle archived', 'zzz', 'archived');
  for (const [name, kind] of [['Needle-image.png', 'image'], ['z.sty', 'style'], ['a.tex', 'tex'], ['B.bib', 'bib'], ['ignore.pdf', 'other']]) await file(db, pathMatch, name!, kind!);
  const changes = db.totalChanges, temporary = await TempDir.create(t), store = (await AppStore.forTest(db, path.join(temporary.path, 'objects'))).withTestContextCatalogSource(manuscriptCatalog()), rows = await searchCatalog(store, 'Needle'); assert.equal(rows.length, 120);
  const noteIds = rows.slice(0, 60).map(row => {if (row.resource.kind !== 'noteGroup') assert.fail('note branch order'); return row.resource.resourceId;}); assert.deepEqual(noteIds, Array.from({length: 60}, (_, i) => uuid(0x2000 + 60 - i))); const manuscripts = rows.slice(60, 120).map(row => {if (row.resource.kind !== 'manuscript') assert.fail('manuscript branch order'); return row.resource.resourceId;}); assert.deepEqual(manuscripts, [pathMatch, ...Array.from({length: 59}, (_, i) => uuid(0x3000 + 60 - i))]); const project = rows[60]!.resource; if (project.kind !== 'manuscript') assert.fail('registered path match'); assert.deepEqual(project.parts.map(part => {if (part.resource.kind !== 'manuscriptFile') assert.fail('text part'); return part.resource.path;}), ['B.bib', 'a.tex', 'z.sty']); assert.deepEqual(await searchCatalog(store, ' Needle '), []); assert.equal(await withDb(store, db => db.totalChanges), changes); assert.equal(await withDb(store, db => db.inTransaction), false);
});
test('catalog_candidate_errors_and_optional_paths_keep_original_validation_order', async t => {
  const db = await database(t), source = manuscriptCatalog(); assert.deepEqual(await catalog.search(source, db, 'not-present', null), []); await manuscript(db, 'not-a-uuid', 'Boundary', 'now', 'active'); await assert.rejects(catalog.search(source, db, 'Boundary', null), kind('Unavailable')); const rows = await catalog.search(source, db, 'Boundary', writingSource()); assert.ok(rows[0]?.resource.kind === 'manuscript' && rows[0].resource.resourceId === 'not-a-uuid' && rows[0].resource.parts.length === 0); await file(db, 'not-a-uuid', 'main.tex', 'tex'); await assert.rejects(catalog.search(source, db, 'Boundary', writingSource()), kind('Unavailable'));
  const changes = db.totalChanges; await observeSql(db,[{action:20,argument1:'note_pages',decision:'deny'}]); const exact = 'é'.repeat(256); assert.equal(Buffer.byteLength(exact), 512); await assert.rejects(catalog.search(source, db, exact, null), kind('Unavailable')); await assert.rejects(catalog.search(source, db, exact + 'a', null), kind('InvalidInput')); await observeSql(db,null); assert.equal(db.totalChanges, changes); assert.equal(db.inTransaction, false);
});
