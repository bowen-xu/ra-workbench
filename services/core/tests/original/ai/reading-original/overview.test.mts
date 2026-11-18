/** Both original paper_overview_docling.rs inline tests, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from '@appthreat/sqlite3';
import {providerInputHasImages} from '@research-assistant/workbench-backend-sdk/generation/provider';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {persistDoclingEvidence, insertPaperFixture, insertRunFixture, runFixture} from './overview-fixture.mts';

test('modality_detection_keeps_text_requests_on_text_transport', () => {
  const text = {auditText: 'text', systemText: null, messages: [{role: 'User', text: 'text', images: []}]};
  const image = {auditText: 'image', systemText: null, messages: [{role: 'User', text: 'image', images: [{contextItemId: 'P1-F1', contextText: 'figure', dataUrl: 'data:image/png;base64,AAAA'}]}]};
  assert.equal(providerInputHasImages(text), false); assert.equal(providerInputHasImages(image), true);
});
test('docling_evidence_keeps_page_level_table_items_without_regions', async () => {
  const db = await sqlite3.open(':memory:');
  try {
    await migrate(db); await insertPaperFixture(db); const run = runFixture(null); await insertRunFixture(db, run);
    const item = {id: 'P1-TABLE1', paperId: 'paper', attachmentId: 'att', contentSha256: 'a'.repeat(64), parseRunId: 'parse', rawRef: '#/tables/0',
      kind: 'table', label: 'table', pageIndex: 2, regions: [], charspan: null, sourceTextHash: 'c'.repeat(64), text: null, tableJson: {grid: [['A']]}};
    const bundle = await persistDoclingEvidence(db, run, [item], new Map());
    assert.equal(bundle.items.length, 1); assert.equal(bundle.items[0]?.citationKey, 'P1-TABLE1');
    assert.equal(bundle.items[0]?.pageIndex, 2n); assert.equal(bundle.items[0]?.currentAnchorStatus, 'page_level');
  } finally {await db.close();}
});
