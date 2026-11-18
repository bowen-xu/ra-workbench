// Original context_session/sources.rs: explicit resource reads, no filesystem grant or recursive expansion.
import {normalizeUuid, defineSerde, type Shape} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import {Error} from './index.mts';
export type Access = 'readOnly' | 'readWrite';
type Group = {resourceId: string; parts: Part[]; newMemberAccess: Access | null; groupAccess: Access | null};
export type Resource = ({kind: 'paperGroup' | 'manuscript' | 'noteGroup'} & Group)
  | {kind: 'paperNotes'; resourceId: string; excludedNoteIds: string[]}
  | {kind: 'paperMetadata' | 'paperPortrait'; resourceId: string}
  | {kind: 'structuredObject' | 'templateCatalog'; resourceId: string; access: Access | null}
  | {kind: 'paper'; resourceId: string; attachmentId: string | null; pageIndex: number | null}
  | {kind: 'note'; resourceId: string}
  | {kind: 'manuscriptFile'; resourceId: string; path: string};
export interface Part {resource: Resource; label: string; selected: boolean; access: Access}
export interface Selection {resource: Resource; label: string}
export const AccessSerde = defineSerde<Access>({kind: 'enum', variants: ['readOnly', 'readWrite'].map(name => ({name, shape: {kind: 'unit'}, unit: true}))});
const string: Shape = {kind: 'string'}, uuid: Shape = {kind: 'uuid'}, option = (item: Shape): Shape => ({kind: 'option', item}), structure = (fields: Record<string, {shape: Shape; default?: never; skipNone?: boolean}>): Shape => ({kind: 'struct', denyUnknown: true, fields}), optional = (item: Shape) => ({shape: option(item), default: null, skipNone: true});
const group = () => structure({resourceId: {shape: string}, parts: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PartSerde.shape}}}, newMemberAccess: optional(AccessSerde.shape), groupAccess: optional(AccessSerde.shape)});
export const ResourceSerde = defineSerde<Resource>({kind: 'enum', tag: 'kind', denyUnknown: true, variants: [
  ...['paperGroup', 'manuscript', 'noteGroup'].map(name => ({name, shape: group()})),
  {name: 'paperNotes', shape: structure({resourceId: {shape: string}, excludedNoteIds: {shape: {kind: 'array', item: string}}})},
  ...['paperMetadata', 'paperPortrait'].map(name => ({name, shape: structure({resourceId: {shape: string}})})),
  ...['structuredObject', 'templateCatalog'].map(name => ({name, shape: structure({resourceId: {shape: string}, access: optional(AccessSerde.shape)} )})),
  {name: 'paper', shape: structure({resourceId: {shape: string}, attachmentId: optional(string), pageIndex: optional({kind: 'u32'})})},
  {name: 'note', shape: structure({resourceId: {shape: uuid}})}, {name: 'manuscriptFile', shape: structure({resourceId: {shape: uuid}, path: {shape: string}})}
]});
export const PartSerde = defineSerde<Part>(structure({resource: {shape: {kind: 'ref', resolve: () => ResourceSerde.shape}}, label: {shape: string}, selected: {shape: {kind: 'bool'}}, access: {shape: AccessSerde.shape}}));
export const SelectionSerde = defineSerde<Selection>(structure({resource: {shape: ResourceSerde.shape}, label: {shape: string}}));
export async function search(db: Connection, query: string): Promise<Selection[]> {
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput'); const found: Selection[] = [];
  try {
    const papers = await db.all("select i.id,a.id as attachment_id,i.title,a.display_name from bibliographic_items i join attachments a on a.item_id=i.id where i.trashed_at is null and a.attachment_kind='pdf' and instr(lower(i.title||' '||a.display_name),lower(?1))>0 order by i.updated_at desc,a.id limit 60", [query]);
    for (const row of papers) found.push({resource: {kind: 'paper', resourceId: String(row.id), attachmentId: String(row.attachment_id), pageIndex: null}, label: `${row.title} · ${row.display_name}`});
    const notes = await db.all("select id,title from note_pages where status='active' and instr(lower(title),lower(?1))>0 order by updated_at desc limit 60", [query]); for (const row of notes) found.push({resource: {kind: 'note', resourceId: normalizeUuid(String(row.id))}, label: `笔记 · ${row.title}`});
    const files = await db.all("select m.id,f.relative_path,m.title from manuscripts m join manuscript_files f on f.manuscript_id=m.id where m.status='active' and f.file_kind in ('tex','bib','style') and instr(lower(m.title||' '||f.relative_path),lower(?1))>0 order by m.updated_at desc,f.relative_path limit 60", [query]); for (const row of files) found.push({resource: {kind: 'manuscriptFile', resourceId: normalizeUuid(String(row.id)), path: String(row.relative_path)}, label: `${row.title} · ${row.relative_path}`});
    return found;
  } catch {throw new Error('Unavailable');}
}
export {materialize, materializeWithContext, MaterializationError} from './sources/materialization.mts';
