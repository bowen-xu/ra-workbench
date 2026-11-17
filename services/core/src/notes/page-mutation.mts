// Original page_mutation.rs, c54f796. One transaction owns subtree metadata and parent block changes.
import type {Connection} from '../storage/connection.mts';
import type {NotePage, NotePageMoveRequest, NoteStatusUpdate} from './model.mts';
import {validateStatus} from './model.mts';
import {NotesError} from './error.mts';
import {siblingIds, applySiblingOrder} from './page-order.mts';
import {pageFrom, syncChildPageBlock, touchParents} from './page-repository.mts';
import {readText, readOptionalText, readInteger, readBoolean, requiredRow, type SqlRow} from './sql-values.mts';
import {deferredTransaction} from './transaction.mts';
export function movePageFrom(connection: Connection, request: NotePageMoveRequest): Promise<NotePage> {return deferredTransaction(connection, tx => movePageIn(tx, request));}
export async function movePageIn(transaction: Connection, request: NotePageMoveRequest): Promise<NotePage> {
  if (request.position < 0n || request.parentPageId === request.pageId) throw new NotesError('InvalidInput', '页面位置无效');
  const row = await transaction.get('select revision, parent_page_id from note_pages where id = ?1', [request.pageId]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound'); const currentRevision = readInteger(row, 'revision'), currentParent = readOptionalText(row, 'parent_page_id');
  if (currentRevision !== request.expectedRevision) throw new NotesError('RevisionConflict', currentRevision);
  if (request.parentPageId !== null && !readBoolean(await requiredRow(transaction, "select exists(select 1 from note_pages where id = ?1 and status <> 'trashed') as value", [request.parentPageId]), 'value')) throw new NotesError('InvalidInput', '父页面不存在');
  let cursor = request.parentPageId;
  while (cursor !== null) {
    if (cursor === request.pageId) throw new NotesError('InvalidInput', '页面树不能形成环路');
    const row = await transaction.get('select parent_page_id from note_pages where id = ?1', [cursor]) as SqlRow | undefined; cursor = row === undefined ? null : readOptionalText(row, 'parent_page_id');
  }
  const insert = (ids: string[]): string[] => {ids.splice(request.position > BigInt(ids.length) ? ids.length : Number(request.position), 0, request.pageId); return ids;};
  if (currentParent === request.parentPageId) await applySiblingOrder(transaction, request.parentPageId, insert(await siblingIds(transaction, currentParent, request.pageId)), request.pageId);
  else {
    await applySiblingOrder(transaction, currentParent, await siblingIds(transaction, currentParent, request.pageId), request.pageId);
    await applySiblingOrder(transaction, request.parentPageId, insert(await siblingIds(transaction, request.parentPageId, request.pageId)), request.pageId);
  }
  await touchParents(transaction, await syncChildPageBlock(transaction, request.pageId));
  await transaction.run("update note_index_state set state = 'dirty' where id = 1", []); return pageFrom(transaction, request.pageId);
}
export function setPageStatusFrom(connection: Connection, request: NoteStatusUpdate): Promise<NotePage> {return deferredTransaction(connection, tx => setPageStatusIn(tx, request));}
export async function setPageStatusIn(transaction: Connection, request: NoteStatusUpdate): Promise<NotePage> {
  if (!validateStatus(request.status)) throw new NotesError('InvalidInput', '笔记状态无效');
  const row = await transaction.get('select revision from note_pages where id = ?1', [request.id]) as SqlRow | undefined;
  if (row === undefined) throw new NotesError('NotFound'); const currentRevision = readInteger(row, 'revision');
  if (currentRevision !== request.expectedRevision) throw new NotesError('RevisionConflict', currentRevision);
  const ids = request.status === 'active' || request.status === 'trashed'
    ? (await transaction.all(`with recursive subtree(id) as (
               select ?1 union all select p.id from note_pages p join subtree s on p.parent_page_id = s.id
             ) select id from subtree`, [request.id]) as SqlRow[]).map(row => readText(row, 'id')) : [request.id];
  for (const id of ids) await transaction.run("update note_pages set status = ?2, trashed_at = case when ?2 = 'trashed' then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else null end, revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1", [id, request.status]);
  const parents = new Set<string>(); for (const id of ids) for (const parent of await syncChildPageBlock(transaction, id)) parents.add(parent);
  await touchParents(transaction, parents); return pageFrom(transaction, request.id);
}
