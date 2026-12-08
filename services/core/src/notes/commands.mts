// Original core/notes/commands.rs, Workbench c54f796. Electron registration binds these same use cases.
import {randomUUID} from 'node:crypto';
import type {AppStore} from '../storage/app-store.mts';
import {StorageError} from '../storage/error.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import type {NoteDocument, NoteDocumentBlock, NoteDocumentSaveRequest, NoteDocumentSnapshot, NoteLink, NoteLinkDraft, NoteListQuery,
  NotePage, NotePageDraft, NotePageMetadataUpdate, NotePageMoveRequest, NotePermanentDeleteReport, NotePermanentDeleteRequest,
  NoteRevisionSummary, NoteSearchPage, NoteSearchQuery, NoteStatusUpdate, ReadingNoteBlock, ReadingNoteDraft, ReadingNoteListQuery, ReadingNoteUpdate} from './model.mts';
import {listRevisionsFrom, loadDocumentFrom, saveDocumentFrom, saveDocumentIn, setRevisionPinnedFrom} from './document-repository.mts';
import {permanentlyDeletePageFrom, permanentlyDeleteReadingNoteFrom} from './lifecycle.mts';
import {externalOutgoingTargetsFrom, listBacklinksFrom, listOutgoingFrom, removeLinkFrom, upsertLinkFrom, validLinkTarget} from './link-repository.mts';
import {hasExternalTargetProviders, observeNoteLinkTargets, observeNoteOwnerTitle} from './target-questions.mts';
import {createPageFrom, createPageWithPaperFrom, listPagesFrom, movePageFrom, setPageStatusFrom, updatePageFrom} from './page-repository.mts';
import {createReadingNoteFrom, listReadingNotesFrom, readingNoteFrom, setReadingNoteStatusFrom, updateReadingNoteFrom} from './reading-note-repository.mts';
import {NoteIndexManager, indexStateFrom, rebuildNoteIndexFrom, searchNotesFrom} from './search.mts';
import {revision, retireReviews} from './conflict-resolution.mts';
import {loadDocumentForSession} from './session-assets.mts';
import {listFrom as listLiteratureFrom, type LiteratureNoteSummary} from './literature-notes.mts';
import {deferredTransaction} from './transaction.mts';

export function listNotePages(store: AppStore, query: NoteListQuery | null): Promise<NotePage[]> {return command(() => store.query(db => listPagesFrom(db, query)));}
export function createNotePage(store: AppStore, draft: NotePageDraft): Promise<NoteDocumentSnapshot> {return command(() => store.query(db => createPageFrom(db, draft)));}
export function updateNotePage(store: AppStore, request: NotePageMetadataUpdate): Promise<NotePage> {return command(() => store.query(db => updatePageFrom(db, request)));}
export function moveNotePage(store: AppStore, request: NotePageMoveRequest): Promise<NotePage> {return command(() => store.query(db => movePageFrom(db, request)));}
export function setNotePageStatus(store: AppStore, request: NoteStatusUpdate): Promise<NotePage> {return command(() => store.query(db => setPageStatusFrom(db, request)));}
export function permanentlyDeleteNotePage(store: AppStore, request: NotePermanentDeleteRequest): Promise<NotePermanentDeleteReport> {
  return command(() => store.query(db => permanentlyDeletePageFrom(db, store.contentDirectory(), request)));
}
export function loadNoteDocument(store: AppStore, pageId: string): Promise<NoteDocumentSnapshot> {return command(() => store.blocking(owned => loadDocumentForSession(owned, pageId)));}
export function saveNoteDocument(store: AppStore, request: NoteDocumentSaveRequest): Promise<NoteDocumentSnapshot> {return command(() => store.query(db => saveDocumentFrom(db, request)));}
export function listNoteRevisions(store: AppStore, pageId: string): Promise<NoteRevisionSummary[]> {return command(() => store.query(db => listRevisionsFrom(db, pageId)));}
export function setNoteRevisionPinned(store: AppStore, pageId: string, revisionId: string, isPinned: boolean): Promise<NoteRevisionSummary> {
  return command(() => store.query(db => setRevisionPinnedFrom(db, pageId, revisionId, isPinned)));
}
export function restoreNoteRevision(store: AppStore, pageId: string, revisionId: string, expectedRevision: bigint): Promise<NoteDocumentSnapshot> {
  return command(() => store.query(db => deferredTransaction(db, async tx => {
    const document = {...await revision(tx, pageId, revisionId), pageId};
    const saved = await saveDocumentIn(tx, {document, expectedRevision, saveReason: 'restore'});
    await retireReviews(tx, pageId); return saved;
  })));
}
function renewBlockIds(blocks: readonly NoteDocumentBlock[]): NoteDocumentBlock[] {
  return blocks.map(block => ({...block, id: randomUUID(), children: renewBlockIds(block.children)}));
}
export function duplicateNotePage(store: AppStore, pageId: string): Promise<NoteDocumentSnapshot> {
  return command(() => store.query(async db => {
    const source = await loadDocumentFrom(db, pageId);
    const created = await createPageFrom(db, {title: `${source.page.title} 副本`, parentPageId: source.page.parentPageId, parentBlockPosition: null});
    const document: NoteDocument = {...source.document, pageId: created.page.id, title: created.page.title, blocks: renewBlockIds(source.document.blocks)};
    return saveDocumentFrom(db, {document, expectedRevision: created.page.revision, saveReason: 'structure'});
  }));
}
export function listReadingNotes(store: AppStore, query: ReadingNoteListQuery | null): Promise<ReadingNoteBlock[]> {return command(() => store.query(db => listReadingNotesFrom(db, query)));}
export function getReadingNote(store: AppStore, id: string): Promise<ReadingNoteBlock> {return command(() => store.query(db => readingNoteFrom(db, id)));}
export function createReadingNote(store: AppStore, draft: ReadingNoteDraft): Promise<ReadingNoteBlock> {return command(() => store.query(db => createReadingNoteFrom(db, draft)));}
export function updateReadingNote(store: AppStore, request: ReadingNoteUpdate): Promise<ReadingNoteBlock> {return command(() => store.query(db => updateReadingNoteFrom(db, request)));}
export function setReadingNoteStatus(store: AppStore, request: NoteStatusUpdate): Promise<ReadingNoteBlock> {return command(() => store.query(db => setReadingNoteStatusFrom(db, request)));}
export function permanentlyDeleteReadingNote(store: AppStore, request: NotePermanentDeleteRequest): Promise<NotePermanentDeleteReport> {
  return command(() => store.query(db => permanentlyDeleteReadingNoteFrom(db, store.contentDirectory(), request)));
}
export function upsertNoteLink(store: AppStore, draft: NoteLinkDraft): Promise<NoteLink> {
  return command(async () => {
    const trimmed = draft.target.id.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    const observed = validLinkTarget(draft.target.kind) && trimmed !== ''
      ? await observeNoteLinkTargets(store, [[draft.target.kind, draft.target.id]])
      : undefined;
    return store.query(db => upsertLinkFrom(db, draft, observed));
  });
}
export function removeNoteLink(store: AppStore, id: string): Promise<void> {return command(() => store.query(db => removeLinkFrom(db, id)));}
export function listNoteLinks(store: AppStore, pageId: string): Promise<NoteLink[]> {
  return command(async () => {
    if (!hasExternalTargetProviders(store)) return store.query(db => listOutgoingFrom(db, pageId));
    const targets = await store.query(db => externalOutgoingTargetsFrom(db, pageId));
    const observed = await observeNoteLinkTargets(store, targets);
    return store.query(db => listOutgoingFrom(db, pageId, observed));
  });
}
export function listNoteBacklinks(store: AppStore, targetKind: string, targetId: string): Promise<NoteLink[]> {
  return command(async () => {
    const observed = validLinkTarget(targetKind)
      ? await observeNoteLinkTargets(store, [[targetKind, targetId]])
      : undefined;
    return store.query(db => listBacklinksFrom(db, targetKind, targetId, observed));
  });
}
export function rebuildNoteIndex(store: AppStore, manager: NoteIndexManager): Promise<void> {
  return command(async () => {
    const interrupt = await store.query(async db => ({interrupt: () => db.interrupt()})); manager.begin(interrupt);
    try {await store.query(db => rebuildNoteIndexFrom(db));}
    catch (cause) {if (cause instanceof StorageError && cause.kind === 'QueryWorker') throw new NotesError('IndexFailed', cause.message); throw cause;}
    finally {manager.finish();}
  });
}
export function cancelNoteIndexRebuild(manager: NoteIndexManager): Promise<boolean> {return command(async () => manager.cancel());}
export function getNoteIndexState(store: AppStore): Promise<string> {return command(() => store.query(db => indexStateFrom(db)));}
export function searchNotes(store: AppStore, query: NoteSearchQuery): Promise<NoteSearchPage> {
  return command(async () => {
    try {return await store.query(db => searchNotesFrom(db, query));}
    catch (cause) {if (cause instanceof StorageError && cause.kind === 'QueryWorker') throw new NotesError('IndexFailed', cause.message); throw cause;}
  });
}
export function createLiteratureNote(store: AppStore, itemId: string): Promise<NoteDocumentSnapshot> {
  return command(async () => {
    const observed = await observeNoteOwnerTitle(store, itemId);
    if (observed !== null && observed.title === null) throw new NotesError('NotFound');
    return store.query(db => createPageWithPaperFrom(db, {title: '文献笔记', parentPageId: null, parentBlockPosition: null}, itemId, observed?.title ?? undefined));
  });
}
export function listLiteratureNotes(store: AppStore, itemId: string): Promise<LiteratureNoteSummary[]> {return command(() => store.query(db => listLiteratureFrom(db, itemId)));}
