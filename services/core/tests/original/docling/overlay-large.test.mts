/** Original page_document JSON size bound, omitted by the earlier port. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openFixtureConnection} from '../agent/sqlite-fixture-owner.mts';
import {buildPageOverlay} from '../../../src/docling/overlay.mts';
import {pageDocument, readPage} from '../../../src/docling/overlay-repository.mts';
import type {DoclingParseRunDetail} from '../../../src/docling/model.mts';
import {encodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

async function connection(document: JsonValue | null) {
  const db = await openFixtureConnection(':memory:');
  await db.exec('create table docling_parse_runs(id text primary key,attachment_id text,parse_status text,json_content text,created_at text,finished_at text);');
  await db.run("insert into docling_parse_runs values('run','attachment','success',?1,'2026-10-24','2026-10-24')", [document === null ? null : encodeJsonValue(document)]);
  return db;
}

function reference(document: JsonValue, page: number) {
  const run: DoclingParseRunDetail = {id: 'run', itemId: 'item-1', attachmentId: 'attachment', contentSha256: 'hash',
    serviceBaseUrl: 'synthetic', doclingStatus: 'success', parseStatus: 'success', errorMessage: null,
    processingTimeSeconds: null, createdAt: '2026-10-24', finishedAt: '2026-10-24', jsonContent: document, rawResponse: null};
  return buildPageOverlay(run, 'attachment', page);
}

function provenance(page: bigint): JsonValue {
  return {page_no: page, bbox: {l: 10n, t: 20n, r: 80n, b: 60n, coord_origin: 'TOPLEFT'}};
}

test('large_parse_returns_only_one_page_and_never_reads_audit_payload', async () => {
  const pages = Array.from({length: 320}, (_, index) => ({page_no: BigInt(index + 1), size: {width: 100n, height: 200n}}));
  const texts = Array.from({length: 320}, (_, index) => ({text: 'synthetic '.repeat(500), prov: [provenance(BigInt(index + 1))]}));
  const document = {pages, texts};
  assert.ok(Buffer.byteLength(encodeJsonValue(document)) > 1_500_000);
  const db = await connection(document);
  try {
    // The ORIGINAL isolated schema has no raw_response column. Selecting or
    // hydrating its audit payload must fail even when that payload is small.
    for (const page of [0, 159, 319]) {
      const projected = await pageDocument(db, 'run', page);
      assert.ok(Buffer.byteLength(encodeJsonValue(projected)) < 6000);
      assert.ok(isJsonObject(projected) && Array.isArray(projected.texts));
      assert.equal(projected.texts.length, 1);
      assert.deepEqual(await readPage(db, 'attachment', page, null), reference(structuredClone(document), page));
    }
  } finally {await db.close();}
});
