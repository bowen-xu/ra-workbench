// Original core/notes/source_labels.rs, Workbench c54f796.
import type {AppStore} from '../storage/app-store.mts';
import type {Connection} from '../storage/connection.mts';
import {NotesError} from './error.mts';
import {command} from './command-boundary.mts';
import {jsonParse, jsonString, jsonText, readText, type SqlRow} from './sql-values.mts';
export interface NoteSourceLabel {readonly pageId: string; readonly label: string}
/** Display snapshots only; never loads documents or resolves linked targets. */
export async function sourceLabelsFrom(connection: Connection, pageIds: readonly string[]): Promise<NoteSourceLabel[]> {
  if (pageIds.length > 500) throw new NotesError('InvalidInput', 'note_source_labels_limit：一次最多读取 500 篇笔记的来源标签。');
  if (pageIds.length === 0) return [];
  let ids: string; try {ids = jsonString(pageIds);} catch (cause) {throw new NotesError('InvalidInput', cause instanceof Error ? cause.message : String(cause));}
  const rows = await connection.all(`select source_page_id, target_snapshot_json from note_links
         where source_page_id in (select value from json_each(?1))
           and target_kind not in ('note_page', 'reading_note', 'claim') order by created_at`, [ids]) as SqlRow[];
  const labels = new Map<string, string[]>();
  for (const row of rows) {
    const id = readText(row, 'source_page_id'), raw = readText(row, 'target_snapshot_json'); let label: string | undefined;
    try {label = jsonText(jsonParse(raw), 'labelSnapshot');} catch {label = undefined;}
    if (label !== undefined && label !== '') {const values = labels.get(id) ?? []; values.push(label); labels.set(id, values);}
  }
  const seen = new Set<string>(), result: NoteSourceLabel[] = [];
  for (const id of pageIds) {if (seen.has(id)) continue; seen.add(id); const values = labels.get(id); labels.delete(id); if (values !== undefined) result.push({pageId: id, label: values.join(' · ')});}
  return result;
}
export function listNoteSourceLabels(store: AppStore, pageIds: readonly string[]): Promise<NoteSourceLabel[]> {
  return command(() => store.query(db => sourceLabelsFrom(db, pageIds)));
}
