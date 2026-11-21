import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {copyDto} from "../../../serde-value.mts";
/** Original ignored actual-controlled-package metadata oracle test; never builds/copies a private plugin. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as sourceTools from '../../../../../src/agent/source-tools.mts';
import {actualPackage, expectedMetadata, metadataRecord, compareRead, Fixture, withDb} from './actual-package-fixture.mts';
import {SQL} from './actual-package-resources.mts';
function object(value: JsonValue | undefined): Record<string, JsonValue> {assert.ok(isJsonObject(value)); return value;}
function array(value: JsonValue | undefined): JsonValue[] {assert.ok(Array.isArray(value)); return value;}
function text(value: JsonValue | undefined): string {assert.ok(typeof value === 'string'); return value;}
test('actual_controlled_package_metadata_bytes_match_app_static_oracle', {skip: 'requires explicit repository .tmp package root and exact content key'}, async t => {
  const [catalog, key] = await actualPackage(), fixture = await Fixture.create(t);
  await withDb(fixture.store, async db => {await db.run(SQL[0]!, ['Unicode Ω\nquoted "value" and \\ slash']); await db.run(SQL[1]!);}); await fixture.mixed(true); await fixture.bindActualPackage(catalog, key);
  assert.equal(fixture.store.paperMetadataSource(), null); assert.equal(fixture.store.paperReadingSource(), null); const metadataBody = await withDb(fixture.store, db => expectedMetadata(db, 'paper')), frozen = copyDto(metadataRecord(fixture.record, metadataBody)), request = fixture.metadataRead(); object(request.arguments).startChar = 0n; object(request.arguments).maxChars = 8000n;
  const expected = sourceTools.evaluate(frozen, request), fullResult = await fixture.execute(structuredClone(request)); assert.ok(!fullResult.is_error, fullResult.content); const full = object(decodeJsonValue(Buffer.from(fullResult.content, 'utf8'))); assert.deepEqual(Buffer.from(text(full.text)), Buffer.from(metadataBody)); compareRead(full, expected); assert.equal(await fixture.proofs(), 0n, 'metadata does not add a durable proof');
  object(request.arguments).startChar = 3n; object(request.arguments).maxChars = 17n; const expectedPage = sourceTools.evaluate(frozen, request), pageResult = await fixture.execute(request); assert.ok(!pageResult.is_error, pageResult.content); const page = object(decodeJsonValue(Buffer.from(pageResult.content, 'utf8'))); compareRead(page, expectedPage); assert.deepEqual(page.readViewId, full.readViewId); assert.equal(await fixture.proofs(), 0n);
  const search = fixture.search(), expectedMetadataSearch = sourceTools.evaluate(frozen, search), firstResult = await fixture.execute(structuredClone(search)); assert.ok(!firstResult.is_error, firstResult.content); const first = object(decodeJsonValue(Buffer.from(firstResult.content, 'utf8'))), metadataId = frozen.input.context[0]!.sourceId, actualMetadata = array(first.matches).filter(value => object(value).sourceId === metadataId), expectedMatches = array(expectedMetadataSearch.matches); assert.equal(actualMetadata.length, expectedMatches.length);
  for (const [index, actual] of actualMetadata.entries()) for (const field of ['sourceId', 'kind', 'resourceId', 'startChar', 'endChar', 'snippetStartChar', 'snippet']) assert.deepEqual(object(actual)[field], object(expectedMatches[index]!)[field], `metadata search field ${field}`);
  const encoded = Buffer.from(encodeJsonValue(first)).toString(); assert.ok(encoded.includes('Note Ω')); assert.ok(encoded.includes('Portrait Ω')); const noteSource = fixture.record.input.context[0]!.sourceId; assert.equal(object(array(first.matches)[0]!).sourceId, noteSource); assert.equal(await fixture.proofs(), 2n, 'only original Note and portrait read proofs exist');
  const again = await fixture.execute(search); assert.ok(!again.is_error, again.content); assert.deepEqual(decodeJsonValue(Buffer.from(again.content, 'utf8')), first); assert.equal(await fixture.proofs(), 2n);
  const slot = await fixture.service.hostMutex.acquire(); try {const host = fixture.service.host; assert.ok(host, 'actual package host was used'); assert.equal(host.packageKey(), key); assert.notEqual(host.requestIdentity(), null);} finally {slot.release();}
  frozen.input.context[0]!.text = await withDb(fixture.store, db => expectedMetadata(db, 'paper')); assert.deepEqual(Buffer.from(frozen.input.context[0]!.text), Buffer.from(metadataBody)); await fixture.service.shutdown(); const stopped = await fixture.service.hostMutex.acquire(); try {assert.equal(fixture.service.host, null);} finally {stopped.release();}
  console.log(Buffer.from(encodeJsonValue({acceptance: 'actual-controlled-context-metadata-package', packageKey: key, readViewId: text(full.readViewId), metadataProofs: 0n, mixedCoreProofs: 2n, normalHostShutdown: true})).toString());
});
