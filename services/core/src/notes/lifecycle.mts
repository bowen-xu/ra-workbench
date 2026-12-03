// Original core/notes/lifecycle.rs, Workbench c54f796. Deletion schedules GC; no file IO.
import type {Connection} from '../storage/connection.mts';
import type {NotePermanentDeleteReport, NotePermanentDeleteRequest} from './model.mts';
import {NotesError} from './error.mts';
import {syncChildPageBlock} from './page-repository.mts';
import {readingNoteFrom} from './reading-note-repository.mts';
import {deferredTransaction} from './transaction.mts';
import {requiredRow, readText, readOptionalText, readInteger, readBoolean, type SqlRow} from './sql-values.mts';

async function verifyTrashed(transaction: Connection, request: NotePermanentDeleteRequest): Promise<void> {
  const current = await transaction.get('select status, revision from note_pages where id = ?1 ', [request.id]) as SqlRow | undefined;
  if (current === undefined) throw new NotesError('NotFound');
  const revision = readInteger(current, 'revision');
  if (revision !== request.expectedRevision) throw new NotesError('RevisionConflict', revision);
  if (readText(current, 'status') !== 'trashed') throw new NotesError('InvalidInput', '只有回收站中的笔记才能永久删除');
}
async function scheduleUnreferencedContent(transaction: Connection, candidates: readonly SqlRow[]): Promise<NotePermanentDeleteReport> {
  let scheduledAssetCount = 0n, estimatedReclaimableBytes = 0n;
  for (const candidate of candidates) {
    const sha256 = readText(candidate, 'sha256'), byteSize = readInteger(candidate, 'byte_size');
    await transaction.run(`insert into content_object_gc_candidates (
                 content_sha256, unreferenced_since, not_before, reason
             )
             select sha256, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                    strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
                    'live_reference_removed'
             from content_objects
             where sha256 = ?1 and not exists (
                 select 1 from content_object_references where content_sha256 = ?1
             )
             on conflict(content_sha256) do nothing`, [sha256]);
    const scheduled = await requiredRow(transaction, `select exists(
               select 1 from content_object_gc_candidates g
               where g.content_sha256 = ?1
                 and not exists(
                   select 1 from content_object_references r
                   where r.content_sha256 = g.content_sha256
                 )
             ) as scheduled`, [sha256]);
    if (readBoolean(scheduled, 'scheduled')) {
      scheduledAssetCount++; const sum = estimatedReclaimableBytes + byteSize;
      estimatedReclaimableBytes = sum > 9_223_372_036_854_775_807n ? 9_223_372_036_854_775_807n : sum < -9_223_372_036_854_775_808n ? -9_223_372_036_854_775_808n : sum;
    }
  }
  return {scheduledAssetCount, estimatedReclaimableBytes, cleanupWarnings: []};
}
export async function permanentlyDeletePageFrom(connection: Connection, _contentDirectory: string, request: NotePermanentDeleteRequest): Promise<NotePermanentDeleteReport> {
  try {return await deferredTransaction(connection, async transaction => {
    await verifyTrashed(transaction, request);
    const parentId = readOptionalText(await requiredRow(transaction, 'select parent_page_id from note_pages where id = ?1', [request.id]), 'parent_page_id');
    const source = await transaction.get('select current_anchor_id from reading_note_sources where page_id=?1', [request.id]) as SqlRow | undefined;
    const sourceAnchor = source === undefined ? null : readOptionalText(source, 'current_anchor_id');
    await transaction.run("delete from note_search where object_kind='reading_note' and object_id in(select block_id from reading_note_sources where page_id=?1)", [request.id]);
    const candidates = await transaction.all(`select distinct c.sha256, c.byte_size
         from note_blocks b join note_block_assets a on a.block_id = b.id
         join content_objects c on c.sha256 = a.content_sha256
         where b.page_id = ?1
         union select c.sha256,c.byte_size from content_objects c join reading_note_sources s on s.content_sha256=c.sha256 where s.page_id=?1
         union select c.sha256,c.byte_size from content_objects c join note_revision_assets a on a.content_sha256=c.sha256 join note_revisions r on r.id=a.revision_id where r.page_id=?1
         union select c.sha256,c.byte_size from content_objects c join hbs_note_baseline_assets a on a.content_sha256=c.sha256 where a.page_id=?1
         union select c.sha256,c.byte_size from content_objects c join hbs_preservation_assets a on a.content_sha256=c.sha256 where a.kind='note' and a.resource_id=?1`, [request.id]) as SqlRow[];
    await transaction.run("delete from note_search where object_kind = 'note_page' and object_id = ?1", [request.id]);
    const descendants = (await transaction.all(`with recursive subtree(id) as (
               select id from note_pages where parent_page_id = ?1
               union all select p.id from note_pages p join subtree s on p.parent_page_id = s.id
             ) select id from subtree`, [request.id]) as SqlRow[]).map(row => readText(row, 'id'));
    await transaction.run(`delete from note_links where source_block_id in (
           select id from note_blocks where block_type = 'childPage'
             and json_extract(content_json, '$.targetId') = ?1
         )`, [request.id]);
    await transaction.run(`delete from note_blocks where block_type = 'childPage'
         and json_extract(content_json, '$.targetId') = ?1`, [request.id]);
    if (parentId !== null) await transaction.run(`update note_pages set revision = revision + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [parentId]);
    await transaction.run(`update note_pages set parent_page_id = null, status = 'active', trashed_at = null,
           revision = revision + 1,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where parent_page_id = ?1`, [request.id]);
    for (const descendant of descendants) await transaction.run(`update note_pages set status = 'active', trashed_at = null,
             revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             where id = ?1`, [descendant]);
    for (const descendant of descendants) for (const parent of await syncChildPageBlock(transaction, descendant)) await transaction.run(`update note_pages set revision = revision + 1,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [parent]);
    // S-prime survives trash/restore, then releases with its permanently deleted owner.
    await transaction.run("delete from hbs_preservations where kind = 'note' and resource_id = ?1", [request.id]);
    await transaction.run('delete from note_pages where id = ?1', [request.id]);
    if (sourceAnchor !== null) await transaction.run('delete from source_anchors where id=?1 and not exists(select 1 from evidence_links where anchor_id=?1) and not exists(select 1 from annotations where anchor_id=?1) and not exists(select 1 from reading_note_sources where current_anchor_id=?1) and not exists(select 1 from ai_evidence_items where anchor_id=?1)', [sourceAnchor]);
    await transaction.run(`with ranked as (
           select id, row_number() over (order by position, id) - 1 as next_position
           from note_pages where parent_page_id is null
         )
         update note_pages set
           revision = revision + case when position <> (select next_position from ranked where ranked.id = note_pages.id) then 1 else 0 end,
           updated_at = case when position <> (select next_position from ranked where ranked.id = note_pages.id)
             then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else updated_at end,
           position = (select next_position from ranked where ranked.id = note_pages.id)
         where id in (select id from ranked)`, []);
    const report = await scheduleUnreferencedContent(transaction, candidates);
    await transaction.run("update note_index_state set state = 'dirty' where id = 1", []); return report;
  });} catch (cause) {if (cause instanceof NotesError) throw cause; throw NotesError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
}
export async function permanentlyDeleteReadingNoteFrom(connection: Connection, contentDirectory: string, request: NotePermanentDeleteRequest): Promise<NotePermanentDeleteReport> {
  const note = await readingNoteFrom(connection, request.id);
  return permanentlyDeletePageFrom(connection, contentDirectory, {...request, id: note.pageId});
}
