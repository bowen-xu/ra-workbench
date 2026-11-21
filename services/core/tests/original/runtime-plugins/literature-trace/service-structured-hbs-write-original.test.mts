import {isFixtureJson} from './fixture-values.mts';
import {ResourceOperationErrorSerde} from '../../../../src/runtime-plugins/literature-hbs/operation.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Original structured_hbs/tests/write_flow.rs four complete tests and five original helpers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {WriteDraft} from '../../../../src/structured-resources.mts';
import {Fixture, RuntimeEvents, resources, testSources, json, SQL, scalar, hostAbsent, calls, type JsonValue, type CatalogOutput} from './service-structured-hbs-original-fixture.mts';
function template(name: string): JsonValue {return {kind: 'reading_template_v1', schemaVersion: 1n, name, fields: [{id: 'question', title: 'Question', question: 'What is the question?'}]};}
async function write(fixture: Fixture, content: string): Promise<WriteDraft> {const resource = await fixture.read(db => resources.get(db, fixture.id)); return {resourceId: resource.id, expectedRevision: resource.revision, content, requestId: 'native-template-write:1', conversationId: null, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: null, editorKind: 'human'};}
function response(value: JsonValue, rejected: boolean): CatalogOutput {return {kind: 'editableTemplate', outcome: {input: {candidateJson: json(value)}, decision: rejected ? {status: 'rejected', message: '模板类型、名称或字段数量无效'} : {status: 'validated', canonicalJson: json(value)}}};}
async function prepared(t: TestContext, outputs: readonly CatalogOutput[]): Promise<Fixture> {const fixture = await Fixture.new(t, [], false, new RuntimeEvents(() => {})); fixture.id = (await fixture.read(db => resources.createTemplate(db, 'Original', 'new-template:1', null))).id; await fixture.responses(outputs); for (const name of ['snapshot-hash', 'snapshot-rows', 'validation-latest']) await fs.unlink(path.join(fixture.package_.path, 'writing/data', `reading-evidence-${name}.v1.sql`)); fixture.key = requireFixtureValue((await fixture.service.catalog.discover()).packages[0]).packageKey; return fixture;}
test('template_write_publishes_once_and_replays_without_reading_sql_or_another_frame', async t => {
  const value = template('Saved through Native'), fixture = await prepared(t, [response(value, false)]), input = await write(fixture, json(value)), result = await fixture.service.writeResource(fixture.store, structuredClone(input)); assert.equal(result.status, 'applied'); assert.deepEqual(result.resource.content, value); assert.equal(result.draft, null); assert.equal(result.validationOrigin, null);
  const replay = await fixture.service.writeResource(fixture.store, input); assert.deepEqual(replay, result); assert.equal(await calls(fixture), 1); await fixture.read(async db => {assert.equal(db.inTransaction, false);}); await fixture.service.shutdown();
});
test('normal_template_rejection_keeps_raw_draft_and_actual_origin_in_operation_replay', async t => {
  const value = template(''), fixture = await prepared(t, [response(value, true)]), input = await write(fixture, json(value)), result = await fixture.service.writeResource(fixture.store, structuredClone(input)); assert.equal(result.status, 'invalid'); assert.equal(result.receipt, null); assert.equal(result.draft!.content, input.content); assert.equal(requireFixtureValue(result.errors[0]).code, 'invalid_content'); assert.equal(requireFixtureValue(result.errors[0]).path, '$'); assert.equal(requireFixtureValue(result.errors[0]).message, '模板类型、名称或字段数量无效'); const origin = result.validationOrigin!; assert.equal(origin.requestId, input.requestId); assert.equal(origin.packageKey, fixture.key); assert.ok(origin.instanceId.length > 0); assert.ok(origin.nativeRequestId.length > 0);
  const replay = await fixture.service.writeResource(fixture.store, input); assert.deepEqual(replay, result); assert.equal(await calls(fixture), 1); await fixture.service.shutdown();
});
test('malformed_json_and_stale_resource_settle_before_an_unused_plugin_decision', async t => {
  const fixture = await prepared(t, []), initial = {...await write(fixture, json(template('Initial formal content'))), requestId: 'seed-template:1'}, seeded = await fixture.read(db => testSources.write(db, initial)); assert.equal(seeded.status, 'applied'); const invalid = await fixture.service.writeResource(fixture.store, await write(fixture, '{ raw invalid')); assert.equal(invalid.status, 'invalid'); assert.equal(requireFixtureValue(invalid.errors[0]).code, 'invalid_json'); assert.equal(invalid.validationOrigin, null); await hostAbsent(fixture);
  const stale = {...await write(fixture, json(template('Stale'))), requestId: 'native-template-write:stale', expectedDraftRevision: invalid.draft!.revision}; stale.expectedRevision -= 1n; const conflict = await fixture.service.writeResource(fixture.store, stale); assert.equal(conflict.status, 'conflict'); assert.equal(conflict.validationOrigin, null); await hostAbsent(fixture); assert.equal(await calls(fixture), 0); await fixture.service.shutdown();
});
test('mismatched_template_input_is_technical_and_preserves_durable_stage_without_normal_result', async t => {
  const value = template('Original dispatch'), fixture = await prepared(t, [response(template('Wrong input'), false)]), input = await write(fixture, json(value)); let error;
  try {await fixture.service.writeResource(fixture.store, structuredClone(input)); assert.fail('expected mismatched template rejection');} catch (cause) {assert.ok(isFixtureJson(cause));error = ResourceOperationErrorSerde.decode(encodeJsonValue(cause));}
  assert.equal(error.code, 'storage_error'); assert.equal(error.requestId, input.requestId); assert.ok(error.message.includes('重试原保存请求')); const native = error.nativeFailure!; assert.equal(native.code, 'plugin_host_response_mismatch'); assert.equal(native.kind, 'technical');
  await fixture.read(async db => {assert.equal(db.inTransaction, false); const resource = await resources.get(db, fixture.id); await resources.attachLatestDraft(db, resource); assert.equal(resource.draft!.content, input.content); for (const sql of SQL['tests/write_flow.rs']) assert.equal(await scalar(db, sql, [input.requestId]), 0n);}); await fixture.service.shutdown();
});
