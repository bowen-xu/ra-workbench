// Original page_creation.rs, c54f796. Creation and its parent block share the existing transaction.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocumentSnapshot, NotePageDraft} from './model.mts';
import {validateTitle} from './model.mts';
import {NotesError} from './error.mts';
import {loadDocumentFrom} from './document-repository.mts';
import {nextPosition, positionChildPageBlock, syncChildPageBlock, touchParents} from './page-repository.mts';
import {readBoolean, readText, requiredRow, type SqlRow} from './sql-values.mts';
import {deferredTransaction} from './transaction.mts';
import {upsertLinkFrom} from './link-repository.mts';
export function createPageFrom(connection: Connection, draft: NotePageDraft): Promise<NoteDocumentSnapshot> {return createPageWithPaperFrom(connection, draft, null);}
export async function createPageWithPaperFrom(connection: Connection, draft: NotePageDraft, itemId: string | null, observedTitle?: string): Promise<NoteDocumentSnapshot> {
  const id = await deferredTransaction(connection, tx => createPageWithPaperIn(tx, draft, itemId, null, observedTitle)); return loadDocumentFrom(connection, id);
}
export async function createPageWithPaperIn(transaction: Connection, draft: NotePageDraft, itemId: string | null, assignedId: string | null, observedTitle?: string): Promise<string> {
  try {
  const title = validateTitle(draft.title); if (title === null) throw new NotesError('InvalidInput', '笔记标题过长');
  if (draft.parentPageId === null && draft.parentBlockPosition !== null) throw new NotesError('InvalidInput', '顶层页面不能指定父页面块位置');
  if (draft.parentBlockPosition !== null && draft.parentBlockPosition < 0n) throw new NotesError('InvalidInput', '子页面块位置无效');
  if (draft.parentPageId !== null && !readBoolean(await requiredRow(transaction,
    'select exists(select 1 from note_pages where id = ?1 and trashed_at is null) as value', [draft.parentPageId]), 'value')) throw new NotesError('InvalidInput', '父页面不存在');
  const id = assignedId ?? randomUUID(), blockId = randomUUID(), position = await nextPosition(transaction, draft.parentPageId);
  await transaction.run(`insert into note_pages
         (id, title, parent_page_id, position, status, is_favorite, revision, schema_version, created_at, updated_at)
         values (?1, ?2, ?3, ?4, 'active', 0, 0, 1,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [id, title, draft.parentPageId, position]);
  await transaction.run(`insert into note_blocks
         (id, scope_kind, page_id, parent_block_id, position, block_type, props_json,
          content_json, plain_text, schema_version, revision, status, is_favorite, created_at, updated_at)
         values (?1, 'page', ?2, null, 0, 'paragraph', '{}',
                 '{"kind":"inline","items":[]}', '', 1, 0, 'active', 0,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [blockId, id]);
  // Assigned IDs use the exact child block supplied by the atomic parent-document group.
  if (draft.parentPageId !== null && assignedId === null) {
    const affected = await syncChildPageBlock(transaction, id);
    if (draft.parentBlockPosition !== null) await positionChildPageBlock(transaction, draft.parentPageId, id, draft.parentBlockPosition);
    await touchParents(transaction, affected);
  }
  if (itemId !== null) {
    const targetKind = 'paper';
    let labelSnapshot: string;
    let observedTargets: ReadonlyMap<string, boolean> | undefined;
    if (observedTitle !== undefined) {
      labelSnapshot = observedTitle;
      observedTargets = new Map([[`${targetKind}:${itemId}`, true]]);
    } else {
      const row = await transaction.get('select title from bibliographic_items where id = ?1 and trashed_at is null', [itemId]) as SqlRow | undefined;
      if (row === undefined) throw new NotesError('NotFound');
      labelSnapshot = readText(row, 'title');
    }
    await upsertLinkFrom(transaction, {sourcePageId: id, sourceBlockId: null, target: {kind: targetKind, id: itemId, labelSnapshot, quoteSnapshot: null}, relation: 'derived_from'}, observedTargets);
  }
  return id;
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' && /^SQLITE_[A-Z_]+$/.test(cause.code)
      && 'errno' in cause && typeof cause.errno === 'number' && Number.isInteger(cause.errno)) throw NotesError.fromDatabase(cause);
    throw cause;
  }
}
