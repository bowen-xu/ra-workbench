// Original core/notes/page_repository.rs, c54f796. Metadata and body share caller transactions.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {NoteListQuery, NotePage, NotePageMetadataUpdate} from './model.mts';
import {validateStatus, validateTitle} from './model.mts';
import {NotesError} from './error.mts';
import {readText, readOptionalText, readInteger, readBoolean, requiredRow, jsonString, type SqlRow} from './sql-values.mts';
import {deferredTransaction} from './transaction.mts';
import {read as readPageState} from './text-change-set.mts';
import {synchronizeMetadata} from '../agent/text-tools/note-review/index.mts';
import {synchronizeTitle} from './hbs.mts';
export {createPageFrom} from './page-creation.mts';
export {movePageFrom, setPageStatusFrom, setPageStatusIn} from './page-mutation.mts';
async function stringList(connection: Connection, sql: string, id: string): Promise<string[]> {
  const rows = await connection.all(sql, [id]) as SqlRow[]; return rows.map(row => readText(row, Object.keys(row)[0] ?? ''));
}
export async function pageFrom(connection: Connection, id: string): Promise<NotePage> {
  const row = await connection.get(`select id, title, parent_page_id, position, status, is_favorite, revision,
                    schema_version, created_at, updated_at, trashed_at,
                    (select target_id from note_links where source_page_id = note_pages.id
                     and source_block_id is null and target_kind not in ('note_page', 'reading_note', 'claim')
                     and relation_type = 'derived_from' order by created_at, id limit 1) as source_item_id
             from note_pages where id = ?1`, [id]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound');
  return {id: readText(row, 'id'), title: readText(row, 'title'), sourceItemId: readOptionalText(row, 'source_item_id'),
    parentPageId: readOptionalText(row, 'parent_page_id'), position: readInteger(row, 'position'), status: readText(row, 'status'),
    isFavorite: readBoolean(row, 'is_favorite'), revision: readInteger(row, 'revision'), schemaVersion: readInteger(row, 'schema_version'),
    projectIds: await stringList(connection, 'select project_id from project_note_pages where page_id = ?1 order by project_id', id),
    tagIds: await stringList(connection, 'select tag_id from note_page_tags where page_id = ?1 order by tag_id', id),
    createdAt: readText(row, 'created_at'), updatedAt: readText(row, 'updated_at'), trashedAt: readOptionalText(row, 'trashed_at')};
}
export async function listPagesFrom(connection: Connection, query: NoteListQuery | null): Promise<NotePage[]> {
  const status = query?.status ?? 'active'; if (!validateStatus(status)) throw new NotesError('InvalidInput', '笔记状态无效');
  const search = (query?.search ?? '').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  const requested = query?.limit ?? 500n, limit = requested < 1n ? 1n : requested > 1000n ? 1000n : requested;
  const rows = await connection.all(`select p.id from note_pages p
         where p.status = ?1
           and (?8 = 'all' or not exists(select 1 from reading_note_sources s where s.page_id=p.id))
           and (?2 is null or p.parent_page_id = ?2)
           and (?3 is null or exists(select 1 from project_note_pages x where x.page_id = p.id and x.project_id = ?3))
           and (?4 is null or exists(select 1 from note_page_tags x where x.page_id = p.id and x.tag_id = ?4))
           and (?5 = '' or p.title like '%' || ?5 || '%' or exists(
                select 1 from note_blocks b where b.page_id = p.id and b.plain_text like '%' || ?5 || '%'))
           and (?6 = '' or p.id > ?6)
         order by case when ?8 = 'all' then p.id else coalesce(p.parent_page_id, '') end,
           case when ?8 = 'all' then 0 else p.position end, p.id limit ?7`,
  [status, query?.parentPageId ?? null, query?.projectId ?? null, query?.tagId ?? null, search, query?.cursor ?? '', limit, query?.kind ?? 'ordinary']) as SqlRow[];
  const pages: NotePage[] = []; for (const row of rows) pages.push(await pageFrom(connection, readText(row, 'id'))); return pages;
}
export async function nextPosition(transaction: Connection, parentPageId: string | null): Promise<bigint> {
  return readInteger(await requiredRow(transaction, `select coalesce(max(position), -1) + 1 as value from note_pages
         where (parent_page_id = ?1 or (parent_page_id is null and ?1 is null))`, [parentPageId]), 'value');
}
async function normalizeParentBlocks(transaction: Connection, parentId: string): Promise<void> {
  const roots = await transaction.all(`select id, block_type from note_blocks
             where page_id = ?1 and parent_block_id is null and status = 'active'
             order by position, id`, [parentId]) as SqlRow[];
  const children = await stringList(transaction, `select b.id from note_blocks b
             join note_pages p on p.id = json_extract(b.content_json, '$.targetId')
             where b.page_id = ?1 and b.parent_block_id is null
               and b.block_type = 'childPage' and b.status = 'active'
               and p.parent_page_id = ?1 and p.status = 'active'
             order by p.position, p.id`, parentId);
  const ordered: string[] = []; let next = 0;
  for (const row of roots) {
    if (readText(row, 'block_type') === 'childPage') {const child = children[next++]; if (child !== undefined) ordered.push(child);}
    else ordered.push(readText(row, 'id'));
  }
  ordered.push(...children.slice(next));
  for (const [position, id] of ordered.entries()) await transaction.run("update note_blocks set position = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1", [id, BigInt(position)]);
}
async function touchParent(transaction: Connection, parentId: string): Promise<void> {
  await transaction.run(`update note_pages set revision = revision + 1,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [parentId]);
}
export async function positionChildPageBlock(transaction: Connection, parentId: string, childId: string, requestedPosition: bigint): Promise<void> {
  if (requestedPosition < 0n) throw new NotesError('InvalidInput', '子页面块位置无效');
  const childBlockId = readText(await requiredRow(transaction, `select id from note_blocks where page_id = ?1 and block_type = 'childPage'
         and status = 'active' and json_extract(content_json, '$.targetId') = ?2`, [parentId, childId]), 'id');
  const ids = (await stringList(transaction, `select id from note_blocks where page_id = ?1 and parent_block_id is null
             and status = 'active' order by position, id`, parentId)).filter(id => id !== childBlockId);
  const insertion = requestedPosition > BigInt(ids.length) ? ids.length : Number(requestedPosition); ids.splice(insertion, 0, childBlockId);
  for (const [position, id] of ids.entries()) await transaction.run(`update note_blocks set position = ?2,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [id, BigInt(position)]);
  const children = await stringList(transaction, `select json_extract(content_json, '$.targetId') from note_blocks
             where page_id = ?1 and parent_block_id is null and block_type = 'childPage'
               and status = 'active' order by position, id`, parentId);
  for (const [position, id] of children.entries()) await transaction.run(`update note_pages set position = ?2,
             revision = revision + case when id <> ?3 and position <> ?2 then 1 else 0 end,
             updated_at = case when id <> ?3 and position <> ?2 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else updated_at end
             where id = ?1`, [id, BigInt(position), childId]);
}
export async function syncChildPageBlock(transaction: Connection, childId: string): Promise<Set<string>> {
  const row = await transaction.get('select parent_page_id, title, status from note_pages where id = ?1', [childId]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound');
  const parentId = readOptionalText(row, 'parent_page_id'), title = readText(row, 'title'), status = readText(row, 'status');
  const existing = await transaction.get(`select id, page_id from note_blocks
             where block_type = 'childPage' and json_extract(content_json, '$.targetId') = ?1
             order by status = 'active' desc limit 1`, [childId]) as SqlRow | undefined;
  const affected = new Set<string>(); if (existing !== undefined) affected.add(readText(existing, 'page_id'));
  if (parentId !== null) {
    affected.add(parentId);
    const content = jsonString({kind: 'reference', targetKind: 'note_page', targetId: childId, labelSnapshot: title, quoteSnapshot: ''});
    if (existing !== undefined) await transaction.run(`update note_blocks set
                 position = case when page_id <> ?2 then coalesce((select max(position) + 1 from note_blocks where page_id = ?2 and parent_block_id is null), 0) else position end,
                 page_id = ?2, parent_block_id = null,
                 block_type = 'childPage', content_json = ?3, plain_text = ?4,
                 status = ?5, trashed_at = case when ?5 = 'trashed'
                   then coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) else null end,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [readText(existing, 'id'), parentId, content, title, status]);
    else await transaction.run(`insert into note_blocks
                 (id, scope_kind, page_id, parent_block_id, position, block_type, props_json,
                  content_json, plain_text, schema_version, revision, status, is_favorite,
                  created_at, updated_at, trashed_at)
                 values (?1, 'page', ?2, null,
                   coalesce((select max(position) + 1 from note_blocks where page_id = ?2 and parent_block_id is null), 0),
                   'childPage', '{}', ?3, ?4, 1, 0, ?5, 0,
                   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                   case when ?5 = 'trashed' then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else null end)`, [randomUUID(), parentId, content, title, status]);
  } else if (existing !== undefined) await transaction.run(`update note_blocks set status = 'trashed',
             trashed_at = coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [readText(existing, 'id')]);
  for (const parent of affected) await normalizeParentBlocks(transaction, parent); return affected;
}
export async function touchParents(transaction: Connection, parents: ReadonlySet<string>): Promise<void> {for (const parent of parents) await touchParent(transaction, parent);}
async function replaceRelations(transaction: Connection, deleteSql: string, insertSql: string, pageId: string, ids: readonly string[]): Promise<void> {
  await transaction.run(deleteSql, [pageId]); for (const id of ids) await transaction.run(insertSql, [pageId, id]);
}
export function updatePageFrom(connection: Connection, request: NotePageMetadataUpdate): Promise<NotePage> {return deferredTransaction(connection, tx => updatePageIn(tx, request));}
export async function updatePageIn(transaction: Connection, request: NotePageMetadataUpdate): Promise<NotePage> {
  const pageId = request.pageId, before = await readPageState(transaction, pageId);
  const revision = await transaction.get('select revision from note_pages where id = ?1', [pageId]) as SqlRow | undefined;
  if (revision === undefined) throw new NotesError('NotFound'); const currentRevision = readInteger(revision, 'revision');
  if (currentRevision !== request.expectedRevision) throw new NotesError('RevisionConflict', currentRevision);
  if (request.isFavorite === true && readBoolean(await requiredRow(transaction, `select exists(select 1 from reading_note_sources where page_id=?1
             and (note_type='highlight' or (note_type='annotation' and trim(quote_exact)<>''))) as value`, [pageId]), 'value')) throw new NotesError('InvalidInput', '附属笔记不支持收藏');
  const previousTitle = readText(await requiredRow(transaction, 'select title from note_pages where id=?1', [pageId]), 'title');
  const titleChanged = request.title !== null && validateTitle(request.title) !== previousTitle;
  if (request.title !== null) {
    const title = validateTitle(request.title); if (title === null) throw new NotesError('InvalidInput', '笔记标题过长');
    await transaction.run('update note_pages set title = ?2, document_title = ?2 where id = ?1', [pageId, title]);
    await touchParents(transaction, await syncChildPageBlock(transaction, pageId));
  }
  if (request.isFavorite !== null) await transaction.run('update note_pages set is_favorite = ?2 where id = ?1', [pageId, request.isFavorite ? 1 : 0]);
  if (request.projectIds !== null) await replaceRelations(transaction, 'delete from project_note_pages where page_id = ?1',
    "insert into project_note_pages(page_id, project_id, added_at) values (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", pageId, request.projectIds);
  if (request.tagIds !== null) await replaceRelations(transaction, 'delete from note_page_tags where page_id = ?1', 'insert into note_page_tags(page_id, tag_id) values (?1, ?2)', pageId, request.tagIds);
  await transaction.run("update note_pages set revision = revision + 1, updated_at = case when ?2 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else updated_at end where id = ?1", [pageId, titleChanged ? 1 : 0]);
  const after = await readPageState(transaction, pageId);
  try {await synchronizeMetadata(transaction, before, after); if (titleChanged) await synchronizeTitle(transaction, pageId, after.title);}
  catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
  await transaction.run("update note_index_state set state = 'dirty' where id = 1", []); return pageFrom(transaction, pageId);
}
