// Original core/notes/navigation.rs: a sidebar gesture commits bodies and favorites together.
import type {Connection} from '../storage/connection.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {NoteDocumentSaveRequestSerde} from './model.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {NoteDocumentSaveRequest, NoteDocumentSnapshot} from './model.mts';
import {loadDocumentFrom, savePreservingIn} from './document-repository.mts';
import {updatePageIn} from './page-repository.mts';
import {listFrom} from './favorites.mts';
import {read} from './text-change-set.mts';
import {checkNavigation, synchronizeNavigation} from '../agent/text-tools/note-review/index.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
export interface NavigationCommit {readonly documents: readonly NoteDocumentSaveRequest[]; readonly expectedFavoriteIds: readonly string[]; readonly favoriteIds: readonly string[]}
export const NavigationCommitSerde = defineSerde<NavigationCommit>({kind: 'struct', denyUnknown: true, fields: {
  documents: {shape: {kind: 'array', item: NoteDocumentSaveRequestSerde.shape}},
  expectedFavoriteIds: {shape: {kind: 'array', item: {kind: 'string'}}},
  favoriteIds: {shape: {kind: 'array', item: {kind: 'string'}}},
}});
export async function commitFrom(db: Connection, request: NavigationCommit): Promise<NoteDocumentSnapshot[]> {
  return deferredTransaction(db, async tx => {
    const previous = await listFrom(tx), desired = new Set(request.favoriteIds), ids = new Set(request.documents.map(save => save.document.pageId));
    if (previous.length !== request.expectedFavoriteIds.length || previous.some((id, index) => id !== request.expectedFavoriteIds[index])
      || desired.size !== request.favoriteIds.length || request.documents.length > 2 || ids.size !== request.documents.length)
      throw new NotesError('InvalidInput', '笔记导航已变化，请刷新后重试。');
    const changed: string[] = [];
    for (const save of request.documents) {
      const before = await loadDocumentFrom(tx, save.document.pageId), reviewBefore = await read(tx, before.page.id);
      try {await checkNavigation(tx, reviewBefore);} catch (cause) {throw new NotesError('InvalidInput', String(cause));}
      if (before.page.status !== 'active') throw new NotesError('InvalidInput', '请先恢复笔记，再移动页面链接。');
      changed.push(before.page.id); await savePreservingIn(tx, save, before.document);
      const reviewAfter = await read(tx, before.page.id);
      try {await synchronizeNavigation(tx, reviewBefore, reviewAfter);} catch (cause) {throw new NotesError('InvalidInput', String(cause));}
    }
    const previousSet = new Set(previous);
    for (const id of new Set([...previousSet, ...desired])) {
      if (previousSet.has(id) === desired.has(id)) continue;
      const before = await loadDocumentFrom(tx, id);
      if (desired.has(id) && before.page.status !== 'active') throw new NotesError('InvalidInput', '只能将活动独立笔记加入收藏。');
      await updatePageIn(tx, {pageId: id, title: null, isFavorite: desired.has(id), projectIds: null, tagIds: null, expectedRevision: before.page.revision});
      if (!changed.includes(id)) changed.push(id);
    }
    for (const [position, id] of request.favoriteIds.entries()) await tx.run('update note_favorite_order set position=?2 where page_id=?1', [id, BigInt(position)]);
    const result: NoteDocumentSnapshot[] = []; for (const id of changed) result.push(await loadDocumentFrom(tx, id)); return result;
  });
}
export function commitNoteNavigation(store: AppStore, request: NavigationCommit): Promise<NoteDocumentSnapshot[]> {return command(() => store.query(db => commitFrom(db, request)));}
