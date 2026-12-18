import { test } from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from '@appthreat/sqlite3';
import type { Connection } from '../storage/connection.mts';
import type { JsonValue } from './model.mts';
import { countDocumentPages, projectCompactReadingText, projectOutline, projectPageRange } from './projection.mts';
import { sourceDocument } from '../agent/context-session/docling-source.mts';
import { descriptorKey } from '../agent/context-session/descriptor-questions.mts';
import { PluginParticipantRegistry } from '../plugin-data/participants/index.mts';
import { registerCoreContentParticipants } from '../plugin-data/participants/core-content.mts';

async function openDb(document: JsonValue | null): Promise<Connection> {
  const db = await sqlite3.open(':memory:');
  await db.exec('create table docling_parse_runs(id text primary key,item_id text,attachment_id text,content_sha256 text,parse_status text,json_content text,created_at text,finished_at text);');
  await db.run(
    "insert into docling_parse_runs values('run-1','item-1','att-1','sha-1','success',?1,'2026-12-16','2026-12-16')",
    [document === null ? null : JSON.stringify(document)],
  );
  return db;
}

function buildLargeTextbookDoc(pageCount: number) {
  const pages: Record<string, JsonValue> = {};
  const texts: JsonValue[] = [];
  const tables: JsonValue[] = [];
  for (let p = 1; p <= pageCount; p++) {
    pages[String(p)] = { page_no: p, size: { width: 612, height: 792 }, image: { dpi: 144, mimetype: 'image/png', size: { width: 1224, height: 1584 } } };
    if (p % 25 === 1) {
      texts.push({
        self_ref: `#/texts/${texts.length}`,
        label: 'section_header',
        text: `Chapter ${Math.ceil(p / 25)}: Core Topic on Page ${p}`,
        prov: [{ page_no: p, bbox: { l: 72.123456, t: 720.654321, r: 540.987654, b: 690.111222, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 36] }],
      });
    }
    // Add 12 verbose Docling text blocks per page so raw JSON exceeds 10 MiB while actual prose stays compact.
    for (let b = 0; b < 12; b++) {
      texts.push({
        self_ref: `#/texts/${texts.length}`,
        parent: { $ref: '#/body' },
        children: [],
        content_layer: 'body',
        label: 'text',
        text: `Page ${p} block ${b}: Bellman optimality equation connects immediate reward and discounted future value.`,
        orig: `Page ${p} block ${b}: Bellman optimality equation connects immediate reward and discounted future value.`,
        prov: [
          {
            page_no: p,
            bbox: { l: 72.123456789, t: 650.987654321 - b * 40, r: 540.555666777, b: 620.111222333 - b * 40, coord_origin: 'BOTTOMLEFT' },
            charspan: [0, 102],
          },
          {
            page_no: p,
            bbox: { l: 72.123456789, t: 615.987654321 - b * 40, r: 540.555666777, b: 590.111222333 - b * 40, coord_origin: 'BOTTOMLEFT' },
            charspan: [0, 102],
          },
        ],
        meta: { padding: 'x'.repeat(1200) },
      });
    }
    if (p === 2) {
      // Docling stores displayed equations with label='formula', text='', and actual equation glyphs in orig.
      texts.push({
        self_ref: `#/texts/${texts.length}`,
        label: 'formula',
        text: '',
        orig: 'q_*(a) .= E[R_t | A_t = a]   (2.1)',
        prov: [{ page_no: p, bbox: { l: 120, t: 420, r: 480, b: 395, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 34] }],
      });
    }
    if (p === 120) {
      tables.push({
        self_ref: '#/tables/0',
        label: 'table',
        prov: [{ page_no: p, bbox: { l: 72, t: 500, r: 540, b: 300, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 20] }],
        data: {
          table_cells: [
            { text: 'Algorithm' },
            { text: 'Policy Type' },
            { text: 'Q-Learning' },
            { text: 'Off-Policy' },
          ],
        },
      });
    }
  }
  return { pages, texts, tables, pictures: [] };
}

test('projects page ranges, outline, and compact reading text from >10 MiB 500-page Docling JSON', async () => {
  const doc = buildLargeTextbookDoc(500);
  const rawBytes = Buffer.byteLength(JSON.stringify(doc), 'utf8');
  assert.ok(rawBytes > 9 * 1024 * 1024, `expected fixture > 9 MiB, got ${rawBytes}`);

  const db = await openDb(doc);
  try {
    assert.equal(await countDocumentPages(db, 'run-1'), 500);

    // 1. Outline stays tiny and captures all chapter headers in page order.
    const outline = await projectOutline(db, 'run-1');
    assert.equal(outline.totalPages, 500);
    assert.equal(outline.sections.length, 20);
    assert.equal(outline.sections[0]?.page, 1);
    assert.match(outline.sections[0]?.text ?? '', /Chapter 1/);
    assert.equal(outline.sections[19]?.page, 476);
    assert.ok(Buffer.byteLength(JSON.stringify(outline), 'utf8') < 16 * 1024);

    // 2. Page range projection returns only requested pages with stable self_ref and bounded size.
    const range = await projectPageRange(db, 'run-1', 119, 120); // 1-based pages 120-121
    assert.equal(range.totalPages, 500);
    assert.ok(range.matchedItems >= 25);
    const projectedBytes = Buffer.byteLength(range.projectedJson, 'utf8');
    assert.ok(projectedBytes < 256 * 1024, `expected small range projection, got ${projectedBytes}`);
    const projectedObj = range.document as Record<string, unknown>;
    assert.equal((projectedObj.tables as unknown[]).length, 1);

    // 3. Compact reading text shrinks >9 MiB raw JSON well below 8 MiB while preserving pages, headings, prose, and table cells.
    const compact = await projectCompactReadingText(db, 'run-1');
    assert.equal(compact.totalPages, 500);
    assert.ok(Buffer.byteLength(compact.text, 'utf8') < 2 * 1024 * 1024, `expected compact reading text < 2 MiB, got ${Buffer.byteLength(compact.text, 'utf8')}`);
    assert.match(compact.text, /=== Page 1 ===/);
    assert.match(compact.text, /## Chapter 1: Core Topic on Page 1/);
    assert.match(compact.text, /\[formula #\/texts\/\d+\] q_\*\(a\) \.= E\[R_t \| A_t = a\] \(2\.1\)/);
    assert.match(compact.text, /=== Page 120 ===/);
    assert.match(compact.text, /\[table #\/tables\/0\] Algorithm \| Policy Type \| Q-Learning \| Off-Policy/);
    assert.match(compact.text, /=== Page 500 ===/);

    // 4. Scoped compact reading text returns only the requested pages.
    const scopedCompact = await projectCompactReadingText(db, 'run-1', { startPage: 119, endPage: 119 });
    assert.match(scopedCompact.text, /=== Page 120 ===/);
    assert.doesNotMatch(scopedCompact.text, /=== Page 119 ===/);
    assert.doesNotMatch(scopedCompact.text, /=== Page 121 ===/);

    // 5. sourceDocument handles >9 MiB 500-page PDF seamlessly in outline, pageRange, and full raw (compact fallback) modes.
    const descriptors = new Map([[
      descriptorKey('source', 'item-1', 'att-1'),
      { memberId: 'att-1', title: 'RL Textbook.pdf', contentSha256: 'sha-1' },
    ]]);
    const outlineDocs = await sourceDocument(db, 'item-1', 'att-1', null, descriptors, 'source', { view: 'outline' });
    assert.equal(outlineDocs.length, 1);
    assert.match(outlineDocs[0]!.text, /"totalPages": 500/);
    assert.match(outlineDocs[0]!.text, /Chapter 1: Core Topic on Page 1/);

    const rangedDocs = await sourceDocument(db, 'item-1', 'att-1', null, descriptors, 'source', {
      view: 'raw',
      pageRange: { startPage: 119, endPage: 120 },
    });
    assert.equal(rangedDocs.length, 1);
    assert.match(rangedDocs[0]!.text, /Q-Learning/);
    assert.ok(Buffer.byteLength(rangedDocs[0]!.text, 'utf8') < 512 * 1024);

    // Full raw read automatically falls back to compact reading text (< 8 MiB) instead of throwing Budget!
    const fullRawDocs = await sourceDocument(db, 'item-1', 'att-1', null, descriptors, 'source');
    assert.equal(fullRawDocs.length, 1);
    assert.match(fullRawDocs[0]!.text, /\[Docling Compact Reading View/);
    assert.match(fullRawDocs[0]!.text, /=== Page 500 ===/);
    assert.ok(Buffer.byteLength(fullRawDocs[0]!.text, 'utf8') < 2 * 1024 * 1024);

    // Single-page authorization still works on >9 MiB PDF and rejects out-of-scope pageRange.
    const singlePageDocs = await sourceDocument(db, 'item-1', 'att-1', 119, descriptors, 'source');
    assert.equal(singlePageDocs.length, 1);
    assert.match(singlePageDocs[0]!.text, /Q-Learning/);
    await assert.rejects(
      () => sourceDocument(db, 'item-1', 'att-1', 119, descriptors, 'source', { pageRange: { startPage: 0, endPage: 2 } }),
      { kind: 'InvalidInput' },
    );

    // 6. core.docling.latestParse supports page-ranged SQLite projection on >9 MiB parses and reports totalPages when whole-doc exceeds 8 MiB.
    const registry = new PluginParticipantRegistry();
    registerCoreContentParticipants(registry);
    const fakeContext = { db, pluginId: 'test', packageKey: 'k', operationAccess: 'read' } as never;
    const rangedReply = await registry.invoke(fakeContext, 'core.docling', 'latestParse', {
      attachmentId: 'att-1',
      contentSha256: 'sha-1',
      includeJson: true,
      startPage: 119,
      endPage: 120,
    }) as { parse: { id: string; totalPages: number; jsonContent: { tables: unknown[] } } };
    assert.equal(rangedReply.parse.id, 'run-1');
    assert.equal(rangedReply.parse.totalPages, 500);
    assert.equal(rangedReply.parse.jsonContent.tables.length, 1);

    await assert.rejects(
      () => registry.invoke(fakeContext, 'core.docling', 'latestParse', {
        attachmentId: 'att-1',
        contentSha256: 'sha-1',
        includeJson: true,
      }),
      /共 500 页/,
    );
  } finally {
    await db.close();
  }
});

test('strips inline base64 PNG URIs so >12 MiB 500-page picture-heavy textbooks succeed in whole-doc latestParse, ranged raw, and view="text"', async () => {
  const pages: Record<string, JsonValue> = {};
  const texts: JsonValue[] = [];
  const pictures: JsonValue[] = [];
  const fakePngUri = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(3200)}`; // ~76 KiB per picture
  for (let p = 1; p <= 500; p++) {
    pages[String(p)] = {
      page_no: p,
      size: { width: 612, height: 792 },
      image: { dpi: 144, mimetype: 'image/png', uri: p <= 20 ? fakePngUri : 'data:image/png;base64,AAAA' },
    };
    if (p !== 70) {
      texts.push({
        self_ref: `#/texts/${texts.length}`,
        label: p % 30 === 1 ? 'section_header' : 'text',
        text: `Page ${p}: Temporal-difference learning bootstraps value estimates online.`,
        prov: [{ page_no: p, bbox: { l: 72, t: 700, r: 540, b: 670, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 72] }],
      });
    }
    if (p % 3 === 1) {
      pictures.push({
        self_ref: `#/pictures/${pictures.length}`,
        label: 'picture',
        prov: [{ page_no: p, bbox: { l: 100, t: 500, r: 500, b: 250, coord_origin: 'BOTTOMLEFT' }, charspan: [0, 0] }],
        image: { dpi: 144, mimetype: 'image/png', size: { width: 800, height: 500 }, uri: fakePngUri },
      });
    }
  }
  const doc = { pages, texts, tables: [], pictures };
  const rawBytes = Buffer.byteLength(JSON.stringify(doc), 'utf8');
  assert.ok(rawBytes > 12 * 1024 * 1024, `expected base64-bloated fixture > 12 MiB, got ${rawBytes}`);

  const db = await openDb(doc);
  try {
    const descriptors = new Map([[
      descriptorKey('source', 'item-1', 'att-1'),
      { memberId: 'att-1', title: 'Sutton-Barto-RL.pdf', contentSha256: 'sha-1' },
    ]]);

    // 1. view="text" with page range returns clean page-tagged prose without coordinates or base64.
    const textDocs = await sourceDocument(db, 'item-1', 'att-1', null, descriptors, 'source', {
      view: 'text',
      pageRange: { startPage: 68, endPage: 74 },
    });
    assert.equal(textDocs.length, 1);
    assert.match(textDocs[0]!.text, /=== Page 69 ===/);
    assert.match(textDocs[0]!.text, /Page 69: Temporal-difference learning/);
    assert.match(textDocs[0]!.text, /=== Page 70 ===\n\[No extractable text\/table blocks on this page/);
    assert.match(textDocs[0]!.text, /=== Page 71 ===/);
    assert.doesNotMatch(textDocs[0]!.text, /data:image\/png;base64/);
    assert.doesNotMatch(textDocs[0]!.text, /coord_origin/);

    // 2. view="raw" with page range strips picture base64 URIs so prose is never drowned out by pictures[].
    const rangedRawDocs = await sourceDocument(db, 'item-1', 'att-1', null, descriptors, 'source', {
      view: 'raw',
      pageRange: { startPage: 68, endPage: 74 },
    });
    assert.equal(rangedRawDocs.length, 1);
    assert.match(rangedRawDocs[0]!.text, /Page 69: Temporal-difference learning/);
    assert.doesNotMatch(rangedRawDocs[0]!.text, /data:image\/png;base64/);

    // 3. Whole-document core.docling.latestParse (no startPage/endPage) strips base64 inside SQLite and succeeds well under 8 MiB!
    const registry = new PluginParticipantRegistry();
    registerCoreContentParticipants(registry);
    const fakeContext = { db, pluginId: 'test', packageKey: 'k', operationAccess: 'read' } as never;
    const fullReply = await registry.invoke(fakeContext, 'core.docling', 'latestParse', {
      attachmentId: 'att-1',
      contentSha256: 'sha-1',
      includeJson: true,
    }) as { parse: { id: string; jsonContent: { texts: unknown[]; pictures: Array<{ image?: Record<string, unknown> }> } } };
    assert.equal(fullReply.parse.id, 'run-1');
    assert.equal(fullReply.parse.jsonContent.texts.length, 499);
    assert.equal(fullReply.parse.jsonContent.pictures.length, pictures.length);
    assert.equal(fullReply.parse.jsonContent.pictures[0]?.image?.uri, undefined);
  } finally {
    await db.close();
  }
});
