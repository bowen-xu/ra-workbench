import {assert, test, migratedConnection, commit, query, jsonString, measure, plan} from './helpers.mts';
import {terms as originalTerms, searchSql, parameters} from '../../../../src/notes/catalog/search.mts';
import {projectionRuntimeFor} from '../../../../src/notes/catalog/text-projection.mts';
import {createNoteTextProjection} from '@research-assistant/note-query';
test('rare_full_text_query_uses_fts_and_reads_no_canonical_bodies', async context => {
  const db = await migratedConnection(context); await commit(db, async tx => {
    for (let index = 0; index < 2400; index++) {
      const id = `page-${String(index).padStart(4, '0')}`; await tx.run("insert into note_pages(id,title,created_at,updated_at)values(?1,'metadata','2026-10-23T00:00:00Z','2026-10-23T00:00:00Z')", [id]);
      const text = index === 1234 ? 'rareabcdef __' : 'unrelated projection'; await tx.run("insert into note_blocks(id,scope_kind,page_id,block_type,props_json,content_json,plain_text,created_at,updated_at)values(?1,'page',?2,'paragraph','{}',?3,'legacy','now','now')", [`block-${String(index).padStart(4, '0')}`, id, jsonString({kind: 'inline', items: [{type: 'text', text, styles: []}]})]);
    }
  });
  for (const text of ['rareabcdef', '__']) {
    const input = originalTerms(text, projectionRuntimeFor(db).text), sql = searchSql(input, null); assert.ok(!sql.includes('note_blocks')); assert.ok(!sql.includes('content_json'));
    const values = parameters(query(), input, null, 20n), result = await measure(db, sql, values); assert.equal(result.rows.length, 1);
    context.diagnostic(`note_catalog_search_measurement term_length=${[...text].length} returned_rows=${result.rows.length} fullscan_steps=${result.fullscan} vm_steps=${result.steps}`);
    if (Buffer.byteLength(text) > 2) {assert.ok(result.fullscan < 64, `FTS must not scan all 2400 cached bodies: ${result.fullscan}`); assert.ok(result.steps < 2000, `rare FTS query should stay selective: ${result.steps}`); const explained = await plan(db, sql, values); assert.ok(explained.includes('VIRTUAL TABLE INDEX'), explained);}
    else assert.ok(result.fullscan >= 2400, 'document the short-term projection scan rather than claiming an FTS seek');
  }
});
test('search_terms_follow_javascript_whitespace_and_validate_bounds', () => {
  const runtime = createNoteTextProjection(), terms = (text: string) => originalTerms(text, runtime);
  assert.deepEqual(terms('\ufeff核心\u00a0概念\u2029ALPHA\ufeff'), ['核心', '概念', 'alpha']); assert.deepEqual(terms('\u0085'), ['\u0085']); assert.throws(() => terms('x'.repeat(513))); assert.throws(() => terms(Array(1400).fill('term').join(' '))); assert.throws(() => terms(Array.from({length: 33}, (_, index) => `term${index}`).join(' ')));
});
