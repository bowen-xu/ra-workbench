/** Retained original catalog tests for note recommendation and ownership validation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import * as catalog from './catalog-bindings.mts';
import {raw, database, id, writingSource, kind, type Resource, type Selection, type Part} from './fixture.mts';
import {SQL} from './catalog-configuration-original-resources.mts';

export async function paperDb(t: TestContext) {const db = await database(t); await db.run(SQL['catalog_tests.rs'][5]!); return db;}

test('focused_note_recommendation_uses_only_identity_metadata', async t => {
  const db = await raw(t); await db.exec(SQL['catalog_tests.rs'][0]!); const note = id(), candidate = (): Selection => ({label: 'old title', resource: {kind: 'note', resourceId: note}});
  assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await db.run(SQL['catalog_tests.rs'][1]!, [note]); const result = await catalog.recommendNote(db, candidate()); assert.equal(result.label, '笔记 · Current title'); assert.equal(result.resource.kind, 'noteGroup'); if (result.resource.kind !== 'noteGroup') assert.fail('note group'); assert.equal(result.resource.resourceId, note); assert.equal(result.resource.groupAccess, 'readWrite'); assert.equal(result.resource.parts.length, 1); assert.equal(result.resource.parts[0]!.selected, true); assert.ok(result.resource.parts[0]!.resource.kind === 'note' && result.resource.parts[0]!.resource.resourceId === note);
  await db.run(SQL['catalog_tests.rs'][2]!, [note]); assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await db.run(SQL['catalog_tests.rs'][3]!); await db.run(SQL['catalog_tests.rs'][4]!); assert.equal((await catalog.recommendNote(db, candidate())).resource.kind, 'note'); await assert.rejects(catalog.recommendNote(db, {label: 'paper', resource: {kind: 'paperMetadata', resourceId: 'paper'}}), kind('InvalidInput'));
});

test('pdf_write_and_nested_groups_are_rejected_even_when_unchecked', async t => {
  const db = await paperDb(t), owner: Resource = {kind: 'paperGroup', newMemberAccess: null, groupAccess: null, resourceId: 'paper', parts: []};
  for (const resource of [{kind: 'paper' as const, resourceId: 'paper', attachmentId: 'pdf', pageIndex: null}, structuredClone(owner)]) {
    const part: Part = {resource, label: 'PDF', selected: false, access: 'readWrite'};
    await assert.rejects(catalog.validateParts(db, owner, 'paper', [part], writingSource()), kind('InvalidInput'));
  }
});
