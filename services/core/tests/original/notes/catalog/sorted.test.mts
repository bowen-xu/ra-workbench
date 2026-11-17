import {assert, test, query, migratedConnection, commit, measure, text} from './helpers.mts';
import type {Connection, PageCatalogQuery} from './helpers.mts';
import {queryFrom} from '../../../../src/notes/catalog/index.mts';
import {ordering, querySql} from '../../../../src/notes/catalog/sorted.mts';
function request(field: string, direction: string): PageCatalogQuery {return {...query(), limit: 2n, sort: {field, direction}};}
async function all(db: Connection, request: PageCatalogQuery): Promise<string[]> {
  const ids: string[] = []; while (true) {const page = await queryFrom(db, request); ids.push(...page.items.map(item => item.id)); if (page.nextCursor !== null) request = {...request, cursor: page.nextCursor}; else return ids;}
}
async function insert(db: Connection, id: string, title: string, time: string): Promise<void> {await db.run('insert into note_pages(id,title,created_at,updated_at)values(?1,?2,?3,?3)', [id, title, time]);}
test('persisted_sort_keys_seek_in_both_directions_with_stable_ties', async context => {
  const db = await migratedConnection(context);
  for (const [id, title, time] of [['a', 'Alpha 2', '2026-10-23T00:00:00Z'], ['b', 'alpha 02', '2026-10-23T00:00:00.000Z'], ['c', 'Alpha 10', '2026-10-23T08:00:00.123+08:00'], ['d', '笔记2', '2026-10-23T00:00:00.124Z'], ['e', '笔记10', '2026-10-22T23:59:59.999Z']] as const) await insert(db, id, title, time);
  const names = (ids: string[]): string[] => ids.map(id => `page:${id}`);
  assert.deepEqual(await all(db, request('title', 'ascending')), names(['d', 'e', 'a', 'b', 'c'])); assert.deepEqual(await all(db, request('title', 'descending')), names(['c', 'a', 'b', 'e', 'd']));
  assert.deepEqual(await all(db, request('updatedAt', 'ascending')), names(['e', 'a', 'b', 'c', 'd'])); assert.deepEqual(await all(db, request('updatedAt', 'descending')), names(['d', 'c', 'a', 'b', 'e']));
  for (const field of ['category', 'source']) for (const direction of ['ascending', 'descending']) assert.deepEqual(await all(db, request(field, direction)), names(['a', 'b', 'c', 'd', 'e']));
  await db.run("update note_pages set is_favorite=1 where id in ('a','e')", []); assert.deepEqual(await all(db, {...request('title', 'descending'), view: 'favorites'}), names(['a', 'e']));
  await db.run("update note_pages set status='archived' where id='e'", []); assert.deepEqual(await all(db, {...request('title', 'ascending'), view: 'archive'}), names(['e']));
});
test('sort_cursor_is_bound_to_sort_scope_and_generation', async context => {
  const db = await migratedConnection(context); for (let index = 0; index < 4; index++) await insert(db, `p${index}`, `笔记${index}`, '2026-10-23T00:00:00Z');
  const initial = request('title', 'ascending'), next = {...initial, cursor: (await queryFrom(db, initial)).nextCursor}; assert.ok(next.cursor !== null);
  await assert.rejects(queryFrom(db, {...next, sort: {field: 'title', direction: 'descending'}}), /note_catalog_cursor_scope/u);
  await db.run("update note_pages set title='changed' where id='p0'", []); await assert.rejects(queryFrom(db, next), /note_catalog_changed/u);
  await assert.rejects(queryFrom(db, {...request('title', 'ascending'), sort: {field: 'title);drop table note_pages;--', direction: 'ascending'}}), /note_catalog_sort_invalid/u);
});
test('every_browse_sort_uses_bounded_index_ranges_including_deep_pages', async context => {
  const db = await migratedConnection(context); await commit(db, async tx => {for (let index = 0; index < 2400; index++) await insert(tx, `p${String(index).padStart(4, '0')}`, `笔记${index}`, '2026-10-23T00:00:00Z'); await tx.run('update note_page_catalog set is_favorite=1', []);});
  for (const field of ['title', 'category', 'source', 'updatedAt']) for (const direction of ['ascending', 'descending']) for (const scope of ['all', 'independent', 'favorites']) for (const deep of [false, true]) {
    const q = {...request(field, direction), limit: 20n, ...(scope === 'favorites' ? {view: 'favorites'} : {category: scope})}; assert.ok(q.sort !== null);
    const order = ordering(q.sort), after = Object.values((await db.get(`select ${order.column} from note_page_catalog where id='p2300'`, [])) ?? {})[0];
    const sql = querySql(order, q, deep); assert.ok(!sql.includes('note_blocks')); const result = await measure(db, sql, ['active', q.category, null, after, 'p2300', 21n]);
    assert.equal(result.rows.length, 21, `${field}/${direction}/${scope}/${deep}`); assert.equal(result.fullscan, 0, sql); assert.ok(result.steps < 1000, sql); assert.equal(result.sorts, 0, sql);
  }
});
test('queries_and_favorite_updates_reuse_keys_without_body_or_collation_work', async context => {
  const db = await migratedConnection(context); await insert(db, 'p', '笔记2', '2026-10-23T00:00:00Z');
  for (const name of ['ra_note_sort_key_v1', 'ra_note_block_projection_v1']) db.function(name, {deterministic: true, innocuous: true, directOnly: false}, (_value: unknown): string => {throw new Error('unexpected projection');});
  await db.run("update note_pages set is_favorite=1 where id='p'", []);
  for (const field of ['title', 'category', 'source', 'updatedAt']) for (const direction of ['ascending', 'descending']) assert.deepEqual(await all(db, request(field, direction)), ['page:p']);
});
test('invalid_timestamp_is_preserved_and_reported_only_in_the_queried_scope', async context => {
  const db = await migratedConnection(context); await insert(db, 'bad', 'bad', 'now'); await db.run("update note_pages set status='trashed' where id='bad'", []);
  assert.deepEqual(await all(db, request('title', 'ascending')), []); await assert.rejects(queryFrom(db, {...request('title', 'ascending'), view: 'trash'}), (error: unknown) => error instanceof Error && error.message.includes('note_catalog_timestamp_invalid') && error.message.includes('pageId=bad'));
  assert.equal(await text(db, "select updated_at from note_pages where id='bad'"), 'now');
});
