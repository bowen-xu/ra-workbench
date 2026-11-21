import {decodeFixtureJson} from './fixture.mts';
import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
/** Complete original catalog_tests.rs paper_db and all six test/helper bodies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as catalog from './catalog-bindings.mts';
import {materialize} from '../../../../src/agent/context-session/sources.mts';
import {PaperMetadataError} from '../../../../src/agent/paper-metadata.mts';
import {raw, database, id, writingSource, withDb, AppStore, TempDir, kind, type Resource, type Selection, type Part} from './fixture.mts';
import * as testSources from './catalog-test-sources.mts';
import {SQL} from './catalog-configuration-original-resources.mts';
export async function paperDb(t: TestContext) {const db = await database(t); await db.run(SQL['catalog_tests.rs'][5]!); return db;}
test('focused_note_recommendation_uses_only_identity_metadata', async t => {
  const db = await raw(t); await db.exec(SQL['catalog_tests.rs'][0]!); const note = id(), candidate = (): Selection => ({label: 'old title', resource: {kind: 'note', resourceId: note}});
  assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await db.run(SQL['catalog_tests.rs'][1]!, [note]); const result = await catalog.recommendNote(db, candidate()); assert.equal(result.label, '笔记 · Current title'); assert.equal(result.resource.kind, 'noteGroup'); if (result.resource.kind !== 'noteGroup') assert.fail('note group'); assert.equal(result.resource.resourceId, note); assert.equal(result.resource.groupAccess, 'readWrite'); assert.equal(result.resource.parts.length, 1); assert.equal(result.resource.parts[0]!.selected, true); assert.ok(result.resource.parts[0]!.resource.kind === 'note' && result.resource.parts[0]!.resource.resourceId === note);
  await db.run(SQL['catalog_tests.rs'][2]!, [note]); assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await db.run(SQL['catalog_tests.rs'][3]!); await db.run(SQL['catalog_tests.rs'][4]!); assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await assert.rejects(catalog.recommendNote(db, {label: 'paper', resource: {kind: 'paperMetadata', resourceId: 'paper'}}), kind('InvalidInput'));
});
test('catalog_groups_metadata_and_portrait_even_without_pdf_and_rechecks_child_ownership', async t => {
  const db = await paperDb(t), rows = await catalog.search(testSources.catalog(), db, 'Synthetic', writingSource()); assert.equal(rows.length, 1); const group = rows[0]!.resource; if (group.kind !== 'paperGroup') assert.fail('paper group'); assert.equal(group.parts.length, 5); assert.ok(group.parts.every(part => part.selected && part.access === 'readWrite'));
  const foreign: Part = {resource: {kind: 'paperMetadata', resourceId: 'other'}, label: 'Metadata', selected: true, access: 'readWrite'}; await assert.rejects(catalog.validateParts(db, group, group.resourceId, [foreign], writingSource()), kind('InvalidInput')); await assert.rejects(catalog.metadata(db, 'other', testSources.metadata));
});
test('unchecked_sources_are_not_read_and_permissions_survive_native_freezing', async t => {
  const db = await paperDb(t), root = await TempDir.create(t), store = (await AppStore.forTest(db, path.join(root.path, 'objects'))).withTestPaperMetadataSource(testSources.metadata), group = (await withDb(store, db => catalog.search(testSources.catalog(), db, '', writingSource())))[0]!.resource; if (group.kind !== 'paperGroup') assert.fail('group'); const parts = group.parts; parts[0]!.access = 'readWrite'; for (const part of parts.slice(1)) part.selected = false; const resource: Resource = {kind: 'paperGroup', newMemberAccess: null, groupAccess: null, resourceId: 'paper', parts}, frozen = await withDb(store, db => materialize(db, store, [resource])); assert.equal(frozen.length, 1); const anchor = decodeFixtureJson(frozen[0]!.anchor!); assert.equal(record(must(anchor)).contextAccess, 'readWrite'); assert.equal(record(must(anchor)).content, 'metadata');
  await withDb(store, db => db.exec(SQL['catalog_tests.rs'][6]!)); if (resource.kind !== 'paperGroup') assert.fail('paper group'); resource.parts[0]!.selected = false; assert.deepEqual(await withDb(store, db => materialize(db, store, [resource])), []);
});
test('metadata_source_keeps_core_identity_revision_and_the_callers_transaction', async t => {
  const root = await TempDir.create(t), store = (await AppStore.forTest(await paperDb(t), path.join(root.path, 'objects'))).withTestPaperMetadataSource(testSources.metadata), resources: Resource[] = [{kind: 'paperMetadata', resourceId: 'paper'}];
  await withDb(store, async db => {const before = (await materialize(db, store, resources))[0]!; await db.exec('BEGIN DEFERRED'); await db.run(SQL['catalog_tests.rs'][7]!); const current = (await materialize(db, store, resources))[0]!, expected = decodeFixtureJson('{"title":"Uncommitted Ω","itemType":"document","abstract":"","year":null,"container":"","volume":"","issue":"","pages":"","url":"","language":"","bibtexKey":"","creators":[],"identifiers":[]}');
    assert.equal(current.text, Buffer.from(encodeCanonicalJsonValue(expected)).toString()); assert.equal(current.sourceId, 'paper:paper:metadata'); assert.equal(current.resourceId, 'paper'); assert.equal(current.kind, 'paper'); assert.equal(current.anchor, '{"content":"metadata"}'); assert.equal(current.revision, `sha256:${createHash('sha256').update(current.text).digest('hex')}`); assert.notEqual(current.revision, before.revision); await db.exec('ROLLBACK'); const restored = (await materialize(db, store, resources))[0]!; assert.equal(restored.text, before.text); assert.equal(restored.revision, before.revision); assert.equal(restored.sourceId, before.sourceId);
  });
});
test('full_metadata_preflight_precedes_portrait_and_reading_note_checks', async t => {
  const empty = await raw(t), unavailable = () => {throw new PaperMetadataError('SourceUnavailable');}; await assert.rejects(catalog.metadata(empty, 'paper', unavailable), kind('SourceUnavailable')); await assert.rejects(catalog.portrait(empty, 'paper', unavailable, () => assert.fail('metadata preflight must precede portrait source')), kind('SourceUnavailable'));
  const db = await paperDb(t); await db.exec(SQL['catalog_tests.rs'][8]!); const root = await TempDir.create(t), store = (await AppStore.forTest(db, path.join(root.path, 'objects'))).withTestPaperMetadataSource(testSources.metadata); await withDb(store, async db => {await assert.rejects(catalog.portrait(db, 'paper', testSources.metadata, () => assert.fail('metadata preflight must precede portrait source')), kind('Unavailable')); await assert.rejects(catalog.readingNotes(db, store, 'paper', ['not-a-uuid']), kind('Unavailable'));});
});
test('pdf_write_and_nested_groups_are_rejected_even_when_unchecked', async t => {
  const db = await paperDb(t), owner: Resource = {kind: 'paperGroup', newMemberAccess: null, groupAccess: null, resourceId: 'paper', parts: []}; for (const resource of [{kind: 'paper' as const, resourceId: 'paper', attachmentId: 'pdf', pageIndex: null}, structuredClone(owner)]) {const part: Part = {resource, label: 'PDF', selected: false, access: 'readWrite'}; await assert.rejects(catalog.validateParts(db, owner, 'paper', [part], writingSource()), kind('InvalidInput'));}
});
