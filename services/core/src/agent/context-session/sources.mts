// Original context_session/sources.rs: explicit resource reads, no filesystem grant or recursive expansion.
import { normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../storage/connection.mts';
import { Error } from './error.mts';

export * from './sources/contracts.mts';
import type { Selection } from './sources/contracts.mts';
import type { SearchAnswers } from './sources/search-questions.mts';
/** Core's own rows of the resource search: notes belong to Core, while plugin
 * kinds are contributed exclusively through declared search providers. */

export async function search(db: Connection, query: string, answered: SearchAnswers = {}): Promise<Selection[]> {
  if (Buffer.byteLength(query) > 512)
    throw new Error('InvalidInput');
  const found: Selection[] = [];
  try {
    const fileKinds: [string, readonly Selection[]][] = [];
    for (const [kind, items] of Object.entries(answered)) {
      if (items === undefined)
        continue;
      if (kind.endsWith('File')) {
        fileKinds.push([kind, items]);
      } else {
        found.push(...items);
      }
    }
    const notes = await db.all("select id,title from note_pages where status='active' and instr(lower(title),lower(?1))>0 order by updated_at desc limit 60", [query]);
    for (const row of notes) {
      found.push({
        resource: { kind: 'note', resourceId: normalizeUuid(String(row.id)) },
        label: `笔记 · ${row.title}`,
      });
    }
    for (const [, items] of fileKinds)
      found.push(...items);
    return found;
  } catch {
    throw new Error('Unavailable');
  }
}
export { materialize, materializeWithContext, MaterializationError } from './sources/materialization.mts';
