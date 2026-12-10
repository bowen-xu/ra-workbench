/** Original recommendation_tests.rs bodies for exact identity metadata and membership. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from '../../../../src/agent/context-session/recommendation.mts';
import {raw, id, writingSource, type Resource, type Selection} from './fixture.mts';
import {SQL} from './catalog-configuration-original-resources.mts';
test('exact_recommendations_need_only_identity_metadata_and_preserve_membership', async t => {
  const db = await raw(t); await db.exec(SQL['recommendation_tests.rs'][0]!); const project = id();
  for (let index = 0; index < 70; index += 1) {const current = index === 0 ? project : id(); for (const sql of SQL['recommendation_tests.rs'].slice(1, 5)) await db.run(sql, [current]);}
  const resources: Resource[] = [{kind: 'manuscriptFile', resourceId: project, path: 'main.tex'}, {kind: 'manuscript', resourceId: project, parts: [], groupAccess: null, newMemberAccess: null}, {kind: 'paper', resourceId: project, attachmentId: project, pageIndex: null}];
  for (const resource of resources) {const result = await resolve(db, {label: 'Stale title that does not match', resource}, writingSource()); assert.equal(result.label, 'Same title'); assert.ok(result.resource.kind === 'manuscript' || result.resource.kind === 'paperGroup'); assert.equal(result.resource.resourceId, project); assert.equal(result.resource.parts.length, 0); assert.equal(result.resource.newMemberAccess, 'readWrite'); assert.equal(result.resource.groupAccess, 'readWrite');}
  const wrong: Resource = {kind: 'paper', resourceId: project, attachmentId: id(), pageIndex: null}; await assert.rejects(resolve(db, {label: 'wrong', resource: wrong}, writingSource())); await assert.rejects(resolve(db, {label: 'wrong', resource: {kind: 'manuscriptFile', resourceId: project, path: '../main.tex'}}, writingSource())); await db.run(SQL['recommendation_tests.rs'][5]!, [project]); await assert.rejects(resolve(db, {label: 'removed', resource: {kind: 'manuscriptFile', resourceId: project, path: 'main.tex'}}, writingSource()));
});
test('open_project_recommendation_needs_no_file_tab_or_file_inventory', async t => {
  const db = await raw(t); await db.exec(SQL['recommendation_tests.rs'][6]!); const candidate = (): Selection => ({label: 'Stale title', resource: {kind: 'manuscript', resourceId: 'project', parts: [], groupAccess: null, newMemberAccess: null}}), result = await resolve(db, candidate(), writingSource()); assert.equal(result.label, 'Project title'); assert.ok(result.resource.kind === 'manuscript' && result.resource.resourceId === 'project' && result.resource.parts.length === 0 && result.resource.groupAccess === 'readWrite'); await db.run(SQL['recommendation_tests.rs'][7]!); await assert.rejects(resolve(db, candidate(), writingSource()));
});
