// Original context_session/catalog.rs: application-owned hierarchy, every child owner rechecked.
import {ContextCatalogReadError} from '../context-catalog.mts';
import {createHash} from 'node:crypto';
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {validatePath} from '@research-assistant/agent-core/workspace';
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import {listHeaders} from '../../structured-resources.mts';
import {StaticManuscriptCatalog, paperCatalogReader, type ContextCatalogSource, type PaperCatalogReader, type ManuscriptCatalogReader} from '../context-catalog.mts';
import type {WritingResourceSource, WritingScope} from '../writing-resources.mts';
import {PaperMetadataError, type PaperMetadataSource} from '../paper-metadata.mts';
import {PaperPortraitError, type PaperPortraitSource} from '../paper-portrait.mts';
import {Error} from './error.mts';
import {ResourceSerde, type Part, type Resource, type Selection, materialize} from './sources.mts';
import * as group from './group-scope.mts';
import * as structured from './structured.mts';
import {memberOwnerKey, noteOwnerKey, ownerNotesKey, type OwnershipAnswers} from './ownership-questions.mts';
import type {CatalogSearchAnswers} from './catalog-questions.mts';
const part = (resource: Resource, label: string): Part => ({resource, label, selected: true, access: resource.kind === 'paper' ? 'readOnly' : 'readWrite'});
async function pairs(db: Connection, sql: string, params: readonly unknown[]): Promise<[string, string][]> {try {const rows = await db.all(sql, params); return rows.map(row => {const values = Object.values(row); if (typeof values[0] !== 'string' || typeof values[1] !== 'string') throw new Error('Unavailable'); return [values[0], values[1]];});} catch {throw new Error('Unavailable');}}
export async function paperNotePages(db: Connection, ownerId: string, ownership?: OwnershipAnswers, ownerKind?: string): Promise<[string, string][]> {
  const derivedLink = "exists(select 1 from note_links l where l.source_page_id=n.id and l.source_block_id is null and l.target_kind='paper' and l.target_id=?1 and l.relation_type='derived_from')";
  let observed: readonly string[] | Error | undefined;
  if (ownerKind !== undefined) observed = ownership?.ownerNotes?.get(ownerNotesKey(ownerKind, ownerId));
  else if (ownership?.ownerNotes !== undefined) {
    for (const [key, value] of ownership.ownerNotes) if (key.endsWith(`:${ownerId}`)) {observed = value; break;}
  }
  if (observed instanceof Error) throw observed;
  if (observed !== undefined) {
    return observed.length === 0
      ? pairs(db, `select n.id,n.title from note_pages n where n.status='active' and ${derivedLink} order by n.created_at,n.id`, [ownerId])
      : pairs(db, `select n.id,n.title from note_pages n where n.status='active' and (n.id in (select value from json_each(?2)) or ${derivedLink}) order by n.created_at,n.id`, [ownerId, JSON.stringify(observed)]);
  }
  return pairs(db, `select n.id,n.title from note_pages n where n.status='active' and (\n        exists(select 1 from reading_note_sources s where s.page_id=n.id and s.paper_id_snapshot=?1)\n        or ${derivedLink})\n        order by n.created_at,n.id`, [ownerId]);
}
export async function recommendNote(db: Connection, candidate: Selection, reading?: boolean): Promise<Selection> {
  if (candidate.resource.kind !== 'note') throw new Error('InvalidInput');
  const id = candidate.resource.resourceId;
  let row;
  try {
    row = reading !== undefined
      ? await db.get("select title from note_pages where id=?1 and status='active'", [id])
      : await db.get("select title,exists(select 1 from reading_note_sources where page_id=n.id) as reading from note_pages n where id=?1 and status='active'", [id]);
  } catch {throw new Error('Unavailable');}
  if (row === undefined || (reading ?? Boolean(row.reading))) return candidate;
  return {label: `笔记 · ${row.title}`, resource: {kind: 'noteGroup', resourceId: id, newMemberAccess: 'readWrite', groupAccess: 'readWrite', parts: [part(candidate.resource, '正文')]}};
}
export function search(source: ContextCatalogSource, db: Connection, query: string, writing: WritingResourceSource | null, answered?: CatalogSearchAnswers): Promise<Selection[]> {return searchWithPapers(source, db, query, writing, source.searchPapers === null ? null : paperCatalogReader(source), answered);}
export function searchWithPapers(source: ContextCatalogSource, db: Connection, query: string, writing: WritingResourceSource | null, papers: PaperCatalogReader | null, answered?: CatalogSearchAnswers): Promise<Selection[]> {const manuscripts = new StaticManuscriptCatalog(source, writing); return searchWithReaders(db, query, papers, source.searchManuscripts === null ? null : manuscripts, answered);}
export async function searchWithReaders(db: Connection, query: string, papers: PaperCatalogReader | null, manuscripts: ManuscriptCatalogReader | null, answered?: CatalogSearchAnswers): Promise<Selection[]> {
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput'); const rows: Selection[] = [];
  if (answered?.primaryGroups !== undefined) {
    for (const candidate of answered.primaryGroups) {
      if (!('parts' in candidate.resource)) throw new Error('Unavailable');
      const id = candidate.resource.resourceId, parts = [...candidate.resource.parts];
      for (const [page, label] of await paperNotePages(db, id, answered.ownership, answered.primaryKind)) {let identity; try {identity = normalizeUuid(page);} catch {throw new Error('Unavailable');} parts.push({...part({kind: 'note', resourceId: identity}, label), selected: false});}
      parts.push(...await structured.paperParts(db, id));
      rows.push({label: candidate.label, resource: {...candidate.resource, parts}});
    }
  } else if (papers !== null) for (const [id, title] of await papers.searchPapers(db, query)) {
    const parts = [part({kind: 'paperMetadata', resourceId: id}, '元数据')]; for (const [attachment, name] of await papers.listPdfAttachments(db, id)) parts.push(part({kind: 'paper', resourceId: id, attachmentId: attachment, pageIndex: null}, name)); parts.push(part({kind: 'paperNotes', resourceId: id, excludedNoteIds: []}, '阅读笔记'));
    for (const [page, label] of await paperNotePages(db, id)) {let identity; try {identity = normalizeUuid(page);} catch {throw new Error('Unavailable');} parts.push({...part({kind: 'note', resourceId: identity}, label), selected: false});} parts.push(...await structured.paperParts(db, id)); rows.push({label: title, resource: {kind: 'paperGroup', resourceId: id, parts, newMemberAccess: 'readWrite', groupAccess: 'readWrite'}});
  }
  const noteRows = answered?.independentNotes ?? await pairs(db, "select id,title from note_pages n where status='active' and not exists(select 1 from reading_note_sources s where s.page_id=n.id) and instr(lower(title),lower(?1))>0 order by updated_at desc,id limit 60", [query]);
  for (const [id, title] of noteRows) {let identity; try {identity = normalizeUuid(id);} catch {throw new Error('Unavailable');} rows.push({label: `笔记 · ${title}`, resource: {kind: 'noteGroup', resourceId: id, parts: [part({kind: 'note', resourceId: identity}, '正文')], newMemberAccess: 'readWrite', groupAccess: 'readWrite'}});}
  if (answered?.directoryGroups !== undefined) rows.push(...answered.directoryGroups);
  else if (manuscripts !== null) for (const [id, title] of await manuscripts.searchManuscripts(db, query)) {const parts: Part[] = []; for (const path of await manuscripts.listTextPaths(db, id)) {let identity; try {identity = normalizeUuid(id);} catch {throw new Error('Unavailable');} parts.push(part({kind: 'manuscriptFile', resourceId: identity, path}, path));} rows.push({label: title, resource: {kind: 'manuscript', resourceId: id, parts, newMemberAccess: 'readWrite', groupAccess: 'readWrite'}});}
  if (answered?.primaryGroups !== undefined || papers !== null) {const label = '全局阅读模板（新建草稿）'; if (query === '' || label.includes(query)) rows.push({label, resource: {kind: 'templateCatalog', resourceId: structured.TEMPLATE_CATALOG_ID, access: 'readOnly'}}); let headers; try {headers = await listHeaders(db, null);} catch {throw new Error('Unavailable');} for (const template of headers.filter(resource => resource.kind === 'readingTemplate' && resource.paperId === null && resource.revision > 0n && resource.title.toLowerCase().includes(query.toLowerCase()))) rows.push({label: template.title, resource: {kind: 'structuredObject', resourceId: template.id, access: 'readOnly'}});}
  return rows;
}
export async function validatePartsWithScope(db: Connection, owner: Resource, id: string, parts: readonly Part[], writing: WritingScope | null, ownership?: OwnershipAnswers): Promise<void> {
  if (parts.length === 0 && !group.isDynamic(owner) || parts.length > 256 || owner.kind === 'noteGroup' && owner.newMemberAccess !== null && owner.groupAccess === null) throw new Error('InvalidInput');
  const provided = ownership?.providedKinds?.has(owner.kind) ?? false;
  if (owner.kind === 'manuscript' && !provided) {if (writing === null) throw new Error('Unavailable'); try {writing = await writing.require();} catch (cause) {if (cause instanceof ContextCatalogReadError) throw Error.fromCatalog(cause); throw cause;}} const keys = new Set<string>();
  for (const part of parts) {let key; try {key = Buffer.from(ResourceSerde.encode(part.resource)).toString();} catch {throw new Error('InvalidInput');} if (rustTrim(part.label) === '' || Buffer.byteLength(part.label) > 4096 || keys.has(key)) throw new Error('InvalidInput'); keys.add(key); let valid = false; const resource = part.resource;
    if (owner.kind === 'paperGroup') {
      if (resource.kind === 'paper' && resource.attachmentId !== null && resource.pageIndex === null) valid = resource.resourceId === id && part.access === 'readOnly' && await group.attachmentOverride(db, id, resource.attachmentId, ownership, owner.kind);
      else if (resource.kind === 'paperNotes') valid = resource.resourceId === id && await validExclusions(db, id, resource.excludedNoteIds, ownership, owner.kind);
      else if (resource.kind === 'paperMetadata' || resource.kind === 'paperPortrait') valid = resource.resourceId === id;
      else if (resource.kind === 'structuredObject') valid = await structured.belongs(db, resource.resourceId, id);
      else if (resource.kind === 'note') {
        const observed = ownership?.noteOwners?.get(noteOwnerKey(owner.kind, resource.resourceId));
        if (observed instanceof Error) throw observed;
        const linkMatch = "exists(select 1 from note_links where source_page_id=?1 and source_block_id is null and target_kind='paper' and target_id=?2 and relation_type='derived_from')";
        if (observed !== undefined) {
          if (observed.includes(id) || (!part.selected && group.isDynamic(owner) && observed.length === 0)) valid = true;
          else {let row; try {row = await db.get(`select ${linkMatch} as valid`, [resource.resourceId, id]);} catch {throw new Error('Unavailable');} valid = Boolean(row?.valid);}
        } else {
          let row; try {row = await db.get(`select exists(select 1 from reading_note_sources where page_id=?1 and paper_id_snapshot=?2) or ${linkMatch} or (?3 and not exists(select 1 from reading_note_sources where page_id=?1)) as valid`, [resource.resourceId, id, !part.selected && group.isDynamic(owner) ? 1 : 0]);} catch {throw new Error('Unavailable');} valid = Boolean(row?.valid);
        }
      }
    } else if (owner.kind === 'manuscript' && resource.kind === 'manuscriptFile' && resource.resourceId === id) {
      let pathValid = true; try {validatePath(resource.path);} catch {pathValid = false;}
      if (pathValid) {
        const observed = ownership?.memberOwners?.get(memberOwnerKey(owner.kind, id, resource.path));
        if (observed instanceof Error) throw observed;
        if (observed !== undefined) valid = observed;
        else {if (writing === null) throw new Error('Unavailable'); try {valid = await writing.isTextPath(resource.path);} catch (cause) {if (cause instanceof ContextCatalogReadError) throw Error.fromCatalog(cause); throw cause;}}
      }
    }
    else if (owner.kind === 'noteGroup' && resource.kind === 'note') valid = resource.resourceId === id;
    if (!valid) throw new Error('InvalidInput');
  }
}
export function source(id: string, role: string, text: string): ContextText {return {sourceId: `paper:${id}:${role}`, kind: 'paper', resourceId: id, revision: 'sha256:' + createHash('sha256').update(text).digest('hex'), anchor: Buffer.from(encodeCanonicalJsonValue({content: role})).toString(), text};}
export async function metadata(db: Connection, id: string, producer: PaperMetadataSource): Promise<ContextText> {try {return source(id, 'metadata', await producer(db, id));} catch (cause) {if (!(cause instanceof PaperMetadataError)) throw cause; throw new Error(cause.kind === 'SourceUnavailable' ? 'SourceUnavailable' : 'Unavailable');}}
export async function portrait(db: Connection, id: string, metadataSource: PaperMetadataSource, producer: PaperPortraitSource): Promise<ContextText> {await metadata(db, id, metadataSource); try {return source(id, 'portrait', await producer(db, id));} catch (cause) {if (!(cause instanceof PaperPortraitError)) throw cause; throw new Error(cause.kind === 'SourceUnavailable' ? 'SourceUnavailable' : 'Unavailable');}}
export async function validExclusions(db: Connection, ownerId: string, ids: readonly string[], ownership?: OwnershipAnswers, ownerKind?: string): Promise<boolean> {if (ids.length > 256 || new Set(ids).size !== ids.length) return false; for (const id of ids) try {normalizeUuid(id);} catch {return false;}
  const otherLink = "not exists(select 1 from note_links where source_page_id=?1 and source_block_id is null and target_kind='paper' and target_id<>?2 and relation_type='derived_from')";
  const lookupNoteOwners = (id: string) => {
    if (ownerKind !== undefined) return ownership?.noteOwners?.get(noteOwnerKey(ownerKind, id));
    if (ownership?.noteOwners === undefined) return undefined;
    for (const [key, value] of ownership.noteOwners) if (key.endsWith(`:${id}`)) return value;
    return undefined;
  };
  for (const id of ids) {
    const observed = lookupNoteOwners(id);
    if (observed instanceof Error) throw observed;
    if (observed !== undefined) {
      if (observed.some(owner => owner !== ownerId)) return false;
      let row; try {row = await db.get(`select ${otherLink} as owned`, [id, ownerId]);} catch {throw new Error('Unavailable');} if (!Boolean(row?.owned)) return false;
    } else {
      let row; try {row = await db.get(`select not exists(select 1 from reading_note_sources where page_id=?1 and paper_id_snapshot<>?2) and ${otherLink} as owned`, [id, ownerId]);} catch {throw new Error('Unavailable');} if (!Boolean(row?.owned)) return false;
    }
  } return true;
}
export async function readingNotes(db: Connection, store: AppStore, ownerId: string, excluded: readonly string[], ownership?: OwnershipAnswers): Promise<ContextText[]> {const producer = store.paperMetadataSource(); if (producer === null) throw new Error('SourceUnavailable'); await metadata(db, ownerId, producer); if (!await validExclusions(db, ownerId, excluded, ownership)) throw new Error('InvalidInput'); const result: ContextText[] = []; for (const [id] of await paperNotePages(db, ownerId, ownership)) {if (excluded.includes(id)) continue; let identity; try {identity = normalizeUuid(id);} catch {throw new Error('Unavailable');} result.push(...await materialize(db, store, [{kind: 'note', resourceId: identity}])); if (result.length > 256 || result.reduce((sum, source) => sum + Buffer.byteLength(source.text), 0) > 8 * 1024 * 1024) throw new Error('Budget');} return result;}
