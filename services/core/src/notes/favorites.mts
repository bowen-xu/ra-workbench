// Original core/notes/favorites.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from '../storage/app-store.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, type SqlRow} from './sql-values.mts';
export interface ReorderFavorites {readonly pageIds: readonly string[]; readonly expectedPageIds: readonly string[]}
export const ReorderFavoritesSerde = defineSerde<ReorderFavorites>({kind: 'struct', denyUnknown: true, fields: {
  pageIds: {shape: {kind: 'array', item: {kind: 'string'}}},
  expectedPageIds: {shape: {kind: 'array', item: {kind: 'string'}}},
}});
export async function listFrom(connection: Connection): Promise<string[]> {
  return (await connection.all(`select f.page_id from note_favorite_order f join note_pages p on p.id=f.page_id
        where p.is_favorite=1 and not exists(select 1 from reading_note_sources s where s.page_id=p.id
          and (s.note_type='highlight' or (s.note_type='annotation' and trim(s.quote_exact)<>'')))
        order by f.position, f.page_id`, []) as SqlRow[]).map(row => readText(row, 'page_id'));
}
const equal = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);
export async function reorderFrom(connection: Connection, request: ReorderFavorites): Promise<void> {
  await deferredTransaction(connection, async transaction => {
    const current = await listFrom(transaction);
    if (!equal(current, request.expectedPageIds) || !equal([...current].sort(), [...request.pageIds].sort()))
      throw new NotesError('InvalidInput', '收藏列表已变化，请刷新后重新排序。');
    for (const [position, id] of request.pageIds.entries()) await transaction.run('update note_favorite_order set position=?2 where page_id=?1', [id, BigInt(position)]);
  });
}
export function listNoteFavorites(store: AppStore): Promise<string[]> {return command(() => store.query(listFrom));}
export function reorderNoteFavorites(store: AppStore, request: ReorderFavorites): Promise<void> {return command(() => store.query(db => reorderFrom(db, request)));}
