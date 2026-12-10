import type {SqlFunctions} from './sql-functions.mts';
import {LEGACY_MIGRATIONS} from './migrations.mts';

/** Neutral workspace note title helper plus aliases required by frozen legacy migrations. */
export function workspaceNoteTitle(value: string): string {
  const name = value.slice(value.lastIndexOf('/') + 1);
  return /\.ranote$/i.test(name) ? name.slice(0, -7) : name;
}
const LEGACY_TITLE_FUNCTION_PATTERN = /\bra_[a-z]+_note_title_v1\b/gu;
const NOTE_TITLE_FUNCTION_NAMES: readonly string[] = Object.freeze([...new Set([
  'ra_workspace_note_title_v1',
  ...LEGACY_MIGRATIONS.flatMap(migration => migration.sql.match(LEGACY_TITLE_FUNCTION_PATTERN) ?? []),
])]);
export function registerFunctions(connection: SqlFunctions): void {
  const handler = (value: unknown): string => {
    if (typeof value !== 'string') throw new TypeError('SQL_TEXT_REQUIRED');
    return workspaceNoteTitle(value);
  };
  for (const name of NOTE_TITLE_FUNCTION_NAMES) {
    connection.function(name, {deterministic: true, innocuous: true, directOnly: false}, handler);
  }
}
