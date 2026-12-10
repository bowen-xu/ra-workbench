import type {SqlFunctions} from './sql-functions.mts';

/** Original storage_schema_compat.rs; deployed v201 views require this without Writing. */
export function workspaceNoteTitle(value: string): string {
  const name = value.slice(value.lastIndexOf('/') + 1);
  return /\.ranote$/i.test(name) ? name.slice(0, -7) : name;
}
export function registerFunctions(connection: SqlFunctions): void {
  connection.function('ra_writing_note_title_v1', {deterministic: true, innocuous: true, directOnly: false}, (value: unknown) => {
    if (typeof value !== 'string') throw new TypeError('SQL_TEXT_REQUIRED');
    return workspaceNoteTitle(value);
  });
}
