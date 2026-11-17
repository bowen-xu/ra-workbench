// Original core/notes/tags.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import type {AppStore} from '../storage/app-store.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {readText, requiredRow, type SqlRow} from './sql-values.mts';
export interface NoteTag {readonly id: string; readonly name: string}
export function listNoteTags(store: AppStore): Promise<NoteTag[]> {
  return command(() => store.query(async db => (await db.all('select id, name from tags order by name collate nocase', []) as SqlRow[])
    .map(row => ({id: readText(row, 'id'), name: readText(row, 'name')}))));
}
export function ensureNoteTag(store: AppStore, name: string): Promise<NoteTag> {
  return command(async () => {
    const normalized = name.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    if (normalized === '' || [...normalized].length > 80) throw new NotesError('InvalidInput', '标签名称无效');
    return store.query(async db => {
      await db.run('insert into tags(id, name) values (?1, ?2) on conflict(name) do nothing', [randomUUID(), normalized]);
      const row = await requiredRow(db, 'select id, name from tags where name = ?1 collate nocase', [normalized]);
      return {id: readText(row, 'id'), name: readText(row, 'name')};
    });
  });
}
