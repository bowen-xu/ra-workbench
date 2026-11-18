// Original notes/performance_tests.rs. Budgets are original assertions, not measured results.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {performance} from 'node:perf_hooks';
import {rebuildNoteIndexFrom, searchNotesFrom} from '../../../src/notes/search.mts';
import {deferredTransaction} from '../../../src/notes/transaction.mts';
import type {NoteSearchQuery} from '../../../src/notes/model.mts';
import {migratedConnection} from './document-save-fixture.mts';
test('dense_library_rebuild_and_search_stay_within_p0_budgets', async t => {
  const db = await migratedConnection(t);
  await deferredTransaction(db, async tx => {for (let index = 0; index < 4_000; index++) {
    const id = `performance-page-${String(index).padStart(4, '0')}`, title = index === 3_999 ? 'needle page' : `Page ${index}`;
    await tx.run("insert into note_pages\n             (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)\n             values (?1, ?2, ?3, 'active', 0, 0, 1, 'now', 'now')", [id, title, index]);
    await tx.run("insert into note_blocks\n             (id, scope_kind, page_id, position, block_type, props_json, content_json, plain_text,\n              schema_version, revision, status, is_favorite, created_at, updated_at)\n             values (?1, 'page', ?2, 0, 'paragraph', '{}', '{\"kind\":\"inline\",\"items\":[]}',\n                     ?3, 1, 0, 'active', 0, 'now', 'now')", [`performance-block-${String(index).padStart(4, '0')}`, id, `fixed fixture text ${index}`]);
  }});
  const rebuildStartedAt = performance.now(); await rebuildNoteIndexFrom(db); const rebuild = performance.now() - rebuildStartedAt;
  const query = (): NoteSearchQuery => ({search: 'needle', status: 'active', objectKinds: ['note_page'], projectId: null, tagId: null, paperId: null, noteType: null, sourceState: null, isFavorite: null, limit: 20n, cursor: null});
  const samples: number[] = []; for (let i = 0; i < 20; i++) {const startedAt = performance.now(), result = await searchNotesFrom(db, query()); samples.push(performance.now() - startedAt); assert.equal(result.items.length, 1);}
  samples.sort((a, b) => a - b); const p50 = samples[10], p95 = samples[19]; assert.ok(p95 !== undefined);
  console.error(`notes performance: rebuild=${rebuild}ms, search_p50=${p50}ms, search_p95=${p95}ms`); assert.ok(rebuild < 5_000); assert.ok(p95 < 250);
});
