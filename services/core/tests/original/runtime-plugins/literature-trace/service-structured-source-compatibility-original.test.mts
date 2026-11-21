import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {string as requireJsonString, array as requireJsonArray} from '../../serde-value.mts';
import {object as requireJsonObject} from "../../serde-value.mts";
/** Original compatibility.rs full tool read helpers and float/scalar pagination case. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';
import {OwnedSubmissionTools} from '../../../../src/agent/source-tools.mts';
import {registration} from '../../../../src/agent/context-session/resource-tools.mts';
import {Fixture, json, decodeJsonValue, SQL, rows, callCount, type ToolCall, type JsonValue} from './service-structured-source-original-fixture.mts';
async function originalToolRead(fixture: Fixture, call: ToolCall): Promise<JsonValue> {const args = structuredClone(call.arguments), frozen = new OwnedSubmissionTools(structuredClone(fixture.record)), [, executor] = (await registration(fixture.store.clone(), structuredClone(fixture.record), new OwnedToolRegistration(frozen.definitions(), frozen))).intoParts(), output = await executor.authorizeAndExecute(call); assert.equal(output.is_error, false, `runtime first read failed for ${json(args)}. ${output.content}`); const value = decodeJsonValue(Buffer.from(output.content)); assert.equal(requireJsonObject(value).turnId, fixture.record.turn_id); delete requireJsonObject(value).turnId; return value;}
async function readFirst(t: TestContext, arguments_: JsonValue): Promise<readonly [JsonValue, number, string]> {
  const runtime = await Fixture.new(t), document = json({pages: {'1': {page_no: 1n, size: {width: 612, height: 792}}}, texts: [{self_ref: '#/texts/0', text: 'Original source 证据 α', prov: [{page_no: 1n, bbox: {l: 1.23318e-7, t: 10, r: 500, b: 50}, charspan: [0n, 9n]}]}]}); await runtime.rawParse(document); const prepared = await runtime.prepared(), expectedId = prepared.projection.snapshotId, expectedHash = prepared.projection.contextHash, rawX = prepared.projection.items[0]!.regions[0]!.rect.x; await runtime.configure([prepared.build, prepared.project], null, false); assert.throws(() => runtime.store.requirePaperReadingSource()); const call = {...structuredClone(runtime.call), arguments: arguments_}, actual = await originalToolRead(runtime, call); await runtime.db(async db => {assert.deepEqual((await rows(db, SQL['tests/compatibility.rs'][0]!))[0], [expectedId, expectedHash]);}); await runtime.service.shutdown(); assert.deepEqual(await runtime.counts(), [1n, 1n]); assert.equal(await callCount(runtime), 2); return [actual, rawX, expectedId];
}
function bits(number: number): bigint {const bytes = new ArrayBuffer(8), view = new DataView(bytes); view.setFloat64(0, number, false); return view.getBigUint64(0, false);}
test('first_freeze_and_paged_tool_text_match_original_json_readback_at_small_coordinate_threshold', async t => {
  const [full, rawX, expectedId] = await readFirst(t, {fileId: 'selected', view: 'structured', maxChars: 8000n}), text = requireJsonString(requireJsonObject(full).text); assert.equal(typeof text, 'string'); const originalBody = decodeJsonValue(Buffer.from(text));
  const firstItem = requireJsonObject(requireFixtureValue(requireJsonArray(requireJsonObject(originalBody).items)[0]));
  const firstRegion = requireJsonObject(requireFixtureValue(requireJsonArray(firstItem.regions)[0]));
  const returnedX = Number(requireJsonObject(firstRegion.rect).x); assert.notEqual(bits(rawX), bits(returnedX), 'fixture must exercise the original JSON float readback boundary'); assert.equal(requireJsonObject(originalBody).snapshotId, expectedId); const coordinateByte = text.indexOf('"x"'); assert.ok(coordinateByte >= 0); const start = [...text.slice(0, coordinateByte)].length;
  const [page, pageRawX, pageId] = await readFirst(t, {fileId: 'selected', view: 'structured', startChar: BigInt(start), maxChars: 17n}); assert.equal(pageId, expectedId); assert.equal(bits(pageRawX), bits(rawX)); assert.equal(requireJsonObject(page).startChar, BigInt(start)); assert.equal(requireJsonObject(page).endChar, BigInt(start + 17)); assert.equal(requireJsonObject(page).nextChar, BigInt(start + 17)); assert.equal(requireJsonObject(page).totalChars, BigInt([...text].length)); assert.equal(requireJsonObject(page).readViewId, requireJsonObject(full).readViewId); assert.equal(requireJsonObject(page).text, [...text].slice(start, start + 17).join(''));
});
