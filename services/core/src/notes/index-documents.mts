// Original core/notes/index_documents.rs. Authoritative, read-only revision/body batching.
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {NoteDocument} from './model.mts';
import {loadDocumentValue} from './document-repository.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {deferredTransaction} from './transaction.mts';
import {readInteger, type SqlRow} from './sql-values.mts';
export interface NoteIndexDocument {readonly pageId: string; readonly revision: bigint; readonly document: NoteDocument}
export async function indexDocumentsFrom(connection: Connection, pageIds: readonly string[]): Promise<NoteIndexDocument[]> {
  if (pageIds.length > 20) throw new NotesError('InvalidInput', 'notes_index_documents_limit：一次最多读取 20 篇笔记的索引正文。');
  if (pageIds.length === 0) return [];
  return deferredTransaction(connection, async transaction => {
    const output: NoteIndexDocument[] = [];
    for (const id of new Set(pageIds)) {
      const row = await transaction.get('select revision from note_pages where id=?1', [id]) as SqlRow | undefined;
      if (row === undefined) throw new NotesError('NotFound');
      output.push({pageId: id, revision: readInteger(row, 'revision'), document: await loadDocumentValue(transaction, id)});
    }
    return output;
  });
}
export function loadNoteIndexDocuments(store: AppStore, pageIds: readonly string[]): Promise<NoteIndexDocument[]> {return command(() => store.query(db => indexDocumentsFrom(db, pageIds)));}
