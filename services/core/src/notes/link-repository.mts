// Original core/notes/link_repository.rs at c54f796; caller owns the SQL connection.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {NoteLink, NoteLinkDraft} from './model.mts';
import {NotesError} from './error.mts';
import {jsonParse, jsonString, jsonText, readText, readOptionalText, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';

export function validLinkTarget(kind: string): boolean {return ['note_page', 'reading_note', 'paper', 'claim', 'manuscript'].includes(kind);}
function validRelation(relation: string): boolean {return ['reference', 'mention', 'derived_from'].includes(relation);}
async function databaseResult<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();} catch (cause) {if (cause instanceof NotesError) throw cause; throw NotesError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
}
async function targetExists(connection: Connection, kind: string, id: string, observedTargets?: ReadonlyMap<string, boolean>): Promise<boolean> {
  const observed = observedTargets?.get(`${kind}:${id}`);
  if (observed !== undefined) return observed;
  const queries: Record<string, string> = {
    note_page: 'select exists(select 1 from note_pages where id = ?1) as value',
    reading_note: 'select exists(select 1 from reading_note_sources where block_id = ?1 or page_id = ?1) as value',
    paper: 'select exists(select 1 from bibliographic_items where id = ?1) as value',
    claim: 'select exists(select 1 from claims where id = ?1) as value',
    workspaceResource: 'select exists(select 1 from manuscripts where id = ?1) as value',
  };
  const sql = Object.hasOwn(queries, kind) ? queries[kind] : undefined; return sql === undefined ? false : readBoolean(await requiredRow(connection, sql, [id]), 'value');
}
async function linkFrom(connection: Connection, id: string, observedTargets?: ReadonlyMap<string, boolean>): Promise<NoteLink> {
  const row = await connection.get(`select id, source_page_id, source_block_id, target_kind, target_id,
                relation_type, target_snapshot_json, created_at
         from note_links where id = ?1`, [id]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound');
  const kind = readText(row, 'target_kind'), targetId = readText(row, 'target_id');
  const rawSnapshot = readText(row, 'target_snapshot_json'); let snapshot; try {snapshot = jsonParse(rawSnapshot);} catch {snapshot = {};}
  return {id: readText(row, 'id'), sourcePageId: readText(row, 'source_page_id'), sourceBlockId: readOptionalText(row, 'source_block_id'),
    target: {kind, id: targetId, labelSnapshot: jsonText(snapshot, 'labelSnapshot') ?? '', quoteSnapshot: jsonText(snapshot, 'quoteSnapshot') ?? null},
    relation: readText(row, 'relation_type'), isBroken: !await targetExists(connection, kind, targetId, observedTargets), createdAt: readText(row, 'created_at')};
}
export function upsertLinkFrom(connection: Connection, draft: NoteLinkDraft, observedTargets?: ReadonlyMap<string, boolean>): Promise<NoteLink> {
  return databaseResult(async () => {
    if (!validLinkTarget(draft.target.kind) || !validRelation(draft.relation) || draft.target.id.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === '') throw new NotesError('InvalidInput', '笔记链接类型或目标无效');
    const sourceExists = readBoolean(await requiredRow(connection, 'select exists(select 1 from note_pages where id = ?1) as value', [draft.sourcePageId]), 'value');
    if (!sourceExists || !await targetExists(connection, draft.target.kind, draft.target.id, observedTargets)) throw new NotesError('NotFound');
    if (draft.sourceBlockId !== null) {
      const belongs = readBoolean(await requiredRow(connection, 'select exists(select 1 from note_blocks where id = ?1 and page_id = ?2) as value', [draft.sourceBlockId, draft.sourcePageId]), 'value');
      if (!belongs) throw new NotesError('InvalidInput', '链接来源块不属于页面');
    }
    const snapshot = jsonString({labelSnapshot: draft.target.labelSnapshot, quoteSnapshot: draft.target.quoteSnapshot}), id = randomUUID();
    await connection.run(`insert into note_links
         (id, source_page_id, source_block_id, target_kind, target_id, relation_type, target_snapshot_json, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         on conflict do update set target_snapshot_json = excluded.target_snapshot_json`,
    [id, draft.sourcePageId, draft.sourceBlockId, draft.target.kind, draft.target.id, draft.relation, snapshot]);
    const stored = await requiredRow(connection, `select id from note_links where source_page_id = ?1
         and (source_block_id = ?2 or (source_block_id is null and ?2 is null))
         and target_kind = ?3 and target_id = ?4 and relation_type = ?5`,
    [draft.sourcePageId, draft.sourceBlockId, draft.target.kind, draft.target.id, draft.relation]);
    return linkFrom(connection, readText(stored, 'id'), observedTargets);
  });
}
export function removeLinkFrom(connection: Connection, id: string): Promise<void> {
  return databaseResult(async () => {if (BigInt((await connection.run('delete from note_links where id = ?1', [id])).changes) === 0n) throw new NotesError('NotFound');});
}
export function externalOutgoingTargetsFrom(connection: Connection, pageId: string): Promise<(readonly [string, string])[]> {
  return databaseResult(async () => {
    const rows = await connection.all("select distinct target_kind, target_id from note_links where source_page_id = ?1 and target_kind <> 'note_page'", [pageId]) as SqlRow[];
    return rows.map(row => [readText(row, 'target_kind'), readText(row, 'target_id')] as const);
  });
}
export function listOutgoingFrom(connection: Connection, pageId: string, observedTargets?: ReadonlyMap<string, boolean>): Promise<NoteLink[]> {
  return databaseResult(async () => {
    const ids = await connection.all('select id from note_links where source_page_id = ?1 order by created_at', [pageId]) as SqlRow[], result: NoteLink[] = [];
    for (const row of ids) result.push(await linkFrom(connection, readText(row, 'id'), observedTargets)); return result;
  });
}
export function listBacklinksFrom(connection: Connection, kind: string, targetId: string, observedTargets?: ReadonlyMap<string, boolean>): Promise<NoteLink[]> {
  return databaseResult(async () => {
    if (!validLinkTarget(kind)) throw new NotesError('InvalidInput', '反向链接目标类型无效');
    // Only a missing source invalidates a backlink. Destination snapshots survive
    // destination deletion and archived/trashed source state; SQL errors propagate.
    await connection.run(`delete from note_links where target_kind = ?1 and target_id = ?2
         and not exists (select 1 from note_pages where id = note_links.source_page_id)`, [kind, targetId]);
    const ids = await connection.all('select id from note_links where target_kind = ?1 and target_id = ?2 order by created_at', [kind, targetId]) as SqlRow[], result: NoteLink[] = [];
    for (const row of ids) result.push(await linkFrom(connection, readText(row, 'id'), observedTargets)); return result;
  });
}
