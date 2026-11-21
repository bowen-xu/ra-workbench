import {isFixtureJson} from './fixture-values.mts';
import {ResourceOperationErrorSerde} from '../../../../src/runtime-plugins/literature-hbs/operation.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
/** Original structured_hbs/tests/review_flow.rs three complete cases and five helpers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {Resource, ReviewDraft} from '../../../../src/structured-resources.mts';
import {Fixture, RuntimeEvents, resources, testSources, portrait, input, json, calls, SQL, scalar, type CatalogOutput} from './service-structured-hbs-original-fixture.mts';
async function candidate(fixture: Fixture): Promise<Resource> {return fixture.read(async db => {const target = await resources.get(db, fixture.id), result = await testSources.write(db, {resourceId: target.id, expectedRevision: target.revision, content: json(portrait(9)), requestId: 'service-candidate:1', conversationId: null, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: null, editorKind: 'agent'}); assert.equal(result.status, 'applied', 'original static candidate fixture must be valid'); return result.resource;});}
const selection = (resource: Resource) => ({resourceId: resource.id, resourceRevision: resource.revision, pendingFieldIds: [...resource.pendingFieldIds], protectedFieldIds: [], reviewedFieldIds: []});
function keep(resource: Resource): ReviewDraft {return {resourceId: resource.id, expectedRevision: resource.revision, requestId: 'service-keep:1', action: 'keep', fieldIds: null, scope: 'unreviewed'};}
function validation(resource: Resource): CatalogOutput {assert.ok(resource.content !== null); return {kind: 'structuredValidation', outcome: {status: 'validated', input: input(resource.content), canonicalJson: json(resource.content)}};}
async function prepared(t: TestContext, validationCalls: number) {const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})), original = await candidate(fixture), selected = selection(original), responses: CatalogOutput[] = [{kind: 'unreviewedFields', selection: {selectedFieldIds: [...selected.pendingFieldIds], input: selected}}]; for (let i = 0; i < validationCalls; i++) responses.push(validation(original)); await fixture.responses(responses); return [fixture, original] as const;}
test('selection_needs_no_unused_reading_sql_and_receipt_replay_does_not_call_native', async t => {
  const [fixture, original] = await prepared(t, 0); for (const name of ['snapshot-hash', 'snapshot-rows', 'validation-latest']) await fs.unlink(path.join(fixture.package_.path, 'writing/data', `reading-evidence-${name}.v1.sql`)); const request = keep(original), kept = await fixture.service.reviewResource(fixture.store, structuredClone(request)); assert.equal(kept.revision, original.revision + 1n); assert.equal(kept.pendingFieldIds.length, 0); assert.deepEqual(kept.content, kept.reviewBaseline); assert.equal(await calls(fixture), 1);
  const replay = await fixture.service.reviewResource(fixture.store, request); assert.equal(replay.revision, kept.revision); assert.equal(await calls(fixture), 1); await fixture.service.shutdown(); assert.ok((await fixture.lifecycle()).endsWith('shutdown\n'));
});
test('trusted_keep_undo_redo_keeps_one_immutable_package_and_the_original_owner', async t => {
  const [fixture, original] = await prepared(t, 2), kept = await fixture.service.reviewResource(fixture.store, keep(original)), restored = await fixture.service.restoreResourceHistory(fixture.store, {resourceId: kept.id, expectedRevision: kept.revision, operationRevision: kept.revision, direction: 'undo', requestId: 'service-history:1'}); assert.deepEqual(restored.content, original.content); assert.deepEqual(restored.reviewBaseline, original.reviewBaseline);
  const redone = await fixture.service.restoreResourceHistory(fixture.store, {resourceId: kept.id, expectedRevision: restored.revision, operationRevision: kept.revision, direction: 'redo', requestId: 'service-history:2'}); assert.deepEqual(redone.content, kept.content); assert.deepEqual(redone.reviewBaseline, kept.reviewBaseline); assert.equal(await calls(fixture), 3); await fixture.service.shutdown(); assert.ok((await fixture.lifecycle()).endsWith('shutdown\n'));
});
test('out_of_scope_selection_is_a_matched_technical_failure_before_any_review_write', async t => {
  const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})), original = await candidate(fixture); await fixture.responses([{kind: 'unreviewedFields', selection: {input: selection(original), selectedFieldIds: ['outside-pending']}}]); const request = keep(original); let error;
  try {await fixture.service.reviewResource(fixture.store, structuredClone(request)); assert.fail('expected review rejection');} catch (cause) {assert.ok(isFixtureJson(cause));error = ResourceOperationErrorSerde.decode(encodeJsonValue(cause));}
  assert.equal(error.requestId, request.requestId); const diagnostic = error.nativeFailure!; assert.equal(diagnostic.kind, 'technical'); assert.equal(diagnostic.outcome, 'rolledBack'); assert.equal(diagnostic.code, 'plugin_host_response_mismatch'); assert.ok(diagnostic.instanceId !== null); assert.ok(diagnostic.nativeRequestId !== null);
  await fixture.read(async db => {const after = await resources.get(db, original.id); assert.equal(after.revision, original.revision); assert.deepEqual(after.content, original.content); assert.deepEqual(after.reviewBaseline, original.reviewBaseline); assert.equal(await scalar(db, SQL['tests/review_flow.rs'][0]!, [request.requestId]), 0n);}); await fixture.service.shutdown();
});
