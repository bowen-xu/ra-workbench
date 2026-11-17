import { test } from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from '@appthreat/sqlite3';
import type { Connection } from '../storage/connection.mts';
import type { JsonValue } from './model.mts';
import { ITEM_COLLECTIONS, buildDocumentOverlay } from './overlay.mts';
import { readPage } from './overlay-repository.mts';

async function connection(document: JsonValue | null): Promise<Connection> {
  const db = await sqlite3.open(':memory:');
  await db.exec('create table docling_parse_runs(id text primary key,attachment_id text,parse_status text,json_content text,created_at text,finished_at text);');
  await db.run("insert into docling_parse_runs values('run','attachment','success',?1,'2026-10-24','2026-10-24')", [document === null ? null : JSON.stringify(document)]);
  return db;
}
function provenance(page: number): JsonValue { return { page_no: page, bbox: { l: 10, t: 20, r: 80, b: 60, coord_origin: 'TOPLEFT' } }; }
test('page projection matches original geometry and stable item references', async () => {
  for (const pages of [
    { '2': { page_no: 2, size: { width: 100, height: 200 } }, '1': { page_no: 1, size: { width: 200, height: 400 } } },
    [{ page_no: 1, size: { width: 200, height: 400 } }, { page_no: 2, size: { width: 100, height: 200 } }],
  ]) {
    const document: Record<string, JsonValue> = { pages };
    for (const [collection] of ITEM_COLLECTIONS) document[collection] = [
      { text: 'other page', prov: [provenance(2)] },
      { label: 'paragraph', text: 'multi page item', prov: [provenance(1), provenance(2)] },
      { self_ref: '#/stable/independent', text: 'stable ref', prov: [provenance(1)] },
      { text: 'no region', prov: 'not an array' }, null, { prov: [null, 'bad', { page_no: '1' }, { page_no: 1.5 }] },
    ];
    const db = await connection(document);
    try {
      for (const page of [0, 1, 2, 0xffff_ffff]) assert.deepEqual(await readPage(db, 'attachment', page, 'run'), buildDocumentOverlay('run', 'attachment', page, document));
      assert.equal((await readPage(db, 'attachment', 0)).items[0]?.rawRef, '#/texts/1');
    } finally { await db.close(); }
  }
});
test('large parse returns only one page and never reads audit payload', async () => {
  const pages = Array.from({ length: 320 }, (_, index) => ({ page_no: index + 1, size: { width: 100, height: 200 } }));
  const texts = Array.from({ length: 320 }, (_, index) => ({ text: 'synthetic '.repeat(500), prov: [provenance(index + 1)] }));
  const document = { pages, texts }; assert.ok(JSON.stringify(document).length > 1_500_000);
  // This schema deliberately has no raw_response column; hydrating it would fail.
  const db = await connection(document);
  try {
    for (const page of [0, 159, 319]) {
      const overlay = await readPage(db, 'attachment', page);
      assert.equal(overlay.items.length, 1);
      assert.deepEqual(overlay, buildDocumentOverlay('run', 'attachment', page, document));
    }
  } finally { await db.close(); }
});
test('page reads preserve owner missing document and parse failures', async () => {
  const db = await connection(null);
  try {
    await assert.rejects(readPage(db, 'attachment', 0, 'missing'), { kind: 'ParseRunNotFound' });
    await assert.rejects(readPage(db, 'other', 0, 'run'), { kind: 'Attachment' });
    await assert.rejects(readPage(db, 'attachment', 0, 'run'), { kind: 'InvalidResponse' });
    await assert.rejects(readPage(db, 'attachment', 0), { kind: 'ParseRunNotFound' });
    await db.run("update docling_parse_runs set json_content='invalid'");
    await assert.rejects(readPage(db, 'attachment', 0), /docling_overlay_invalid_json.*run=run/);
  } finally { await db.close(); }
});
