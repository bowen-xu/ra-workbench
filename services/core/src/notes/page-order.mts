// Original page_order.rs, c54f796. Only changed siblings and the explicitly moved page gain revisions.
import type {Connection} from '../storage/connection.mts';
import {readText, type SqlRow} from './sql-values.mts';
export async function siblingIds(transaction: Connection, parent: string | null, excluded: string): Promise<string[]> {
  const rows = await transaction.all(`select id from note_pages
         where (parent_page_id = ?1 or (parent_page_id is null and ?1 is null)) and id <> ?2
         order by position, id`, [parent, excluded]) as SqlRow[]; return rows.map(row => readText(row, 'id'));
}
export async function applySiblingOrder(transaction: Connection, parent: string | null, ids: readonly string[], movingId: string): Promise<void> {
  for (const [position, id] of ids.entries()) await transaction.run(`update note_pages set
               parent_page_id = ?2,
               position = ?3,
               revision = revision + case when parent_page_id is not ?2 or position <> ?3 or id = ?4 then 1 else 0 end,
               updated_at = case when parent_page_id is not ?2 or position <> ?3 or id = ?4
                 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else updated_at end
             where id = ?1`, [id, parent, BigInt(position), movingId]);
}
