// Original context_session/group_scope.rs: durable object grants resolve inventory only at use time.
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {validatePath} from '@research-assistant/agent-core/workspace';
import type {Connection} from '../../storage/connection.mts';
import type {WritingResourceSource} from '../writing-resources.mts';
import {WritingScope} from '../writing-resources.mts';
import {getHeader} from '../../structured-resources.mts';
import {Error} from './error.mts';
import {ResourceSerde, type Resource, type Part, type Access} from './sources.mts';
import * as catalog from './catalog.mts';
import {labelWithScope} from './resource-grants.mts';
import {paperParts} from './structured.mts';
import {labelIdentity, type LabelAnswers} from './label-questions.mts';
import type {InventoryAnswers} from './inventory-questions.mts';
import {memberOwnerKey, noteOwnerKey, type OwnershipAnswers} from './ownership-questions.mts';
export function isDynamic(resource: Resource): boolean {return (resource.kind === 'paperGroup' || resource.kind === 'manuscript') && resource.newMemberAccess !== null || resource.kind === 'noteGroup' && resource.newMemberAccess !== null && resource.groupAccess !== null;}
export function compact(resource: Resource): Resource {const result = structuredClone(resource); if ((result.kind!=='paperGroup'&&result.kind!=='manuscript'&&result.kind!=='noteGroup') || result.newMemberAccess === null) return result; const paper = result.kind === 'paperGroup'; result.parts = result.parts.filter(part => {if (paper && part.resource.kind === 'note' && !part.selected) return false; const inherited = part.resource.kind === 'paper' ? 'readOnly' : result.newMemberAccess; return !part.selected || part.access !== inherited || paper && part.resource.kind === 'note' || part.resource.kind === 'paperNotes' && part.resource.excludedNoteIds.length !== 0;}).map(part => ({...part, label: '权限覆盖'})); return result;}
export function parts(db: Connection, resource: Resource, source: WritingResourceSource | null, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Part[]> {return partsWithScope(db, resource, source === null ? null : WritingScope.Static(source), inventories, answers, ownership);}
export async function partsWithScope(db: Connection, resource: Resource, source: WritingScope | null, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Part[]> {
  if (resource.kind !== 'paperGroup' && resource.kind !== 'manuscript' && resource.kind !== 'noteGroup') throw new Error('InvalidInput'); const id = resource.resourceId, saved = resource.parts, access = resource.newMemberAccess;
  await catalog.validatePartsWithScope(db, resource, id, saved, source, ownership); if (access === null) {const copied = structuredClone(saved); applyCeiling(resource, copied); return copied;} const current: Part[] = [];
  switch (resource.kind) {
    case 'paperGroup': {
      const groupLabel = answers?.get(labelIdentity(resource));
      if (groupLabel === undefined) await labelWithScope(db, {kind: 'paperMetadata', resourceId: id}, source, answers);
      else if (groupLabel instanceof Error) throw groupLabel;
      else if (groupLabel === null) throw new Error('SourceUnavailable');
      current.push(member({kind: 'paperMetadata', resourceId: id}, '元数据', access)); let rows; const observed = inventories?.get(labelIdentity(resource)); if (observed instanceof Error) throw observed; if (observed !== undefined) rows = observed.map(row => ({id: row.id, display_name: row.label})); else try {rows = await db.all("select id,display_name from attachments where item_id=?1 and attachment_kind='pdf' order by created_at,id", [id]);} catch {throw new Error('Unavailable');}
      for (const row of rows) current.push(member({kind: 'paper', resourceId: id, attachmentId: String(row.id), pageIndex: null}, String(row.display_name), 'readOnly')); current.push(member({kind: 'paperNotes', resourceId: id, excludedNoteIds: []}, '阅读笔记', access)); current.push(...(await paperParts(db, id)).map(part => ({...part, access})));
      for (const part of saved.filter(part => part.resource.kind === 'note')) {try {await labelWithScope(db, part.resource, source); current.push(structuredClone(part));} catch {/* Original legacy leaves whose source disappeared are omitted. */}} break;
    }
    case 'manuscript': {
      const groupLabel = answers?.get(labelIdentity(resource));
      if (groupLabel !== undefined) {
        if (groupLabel instanceof Error) throw groupLabel;
        if (groupLabel === null) throw new Error('SourceUnavailable');
      } else {
        let row; try {row = await db.get("select exists(select 1 from manuscripts where id=?1 and status='active') as active", [id]);} catch {throw new Error('Unavailable');} if (!Boolean(row?.active)) throw new Error('SourceUnavailable');
      }
      let owner; try {owner = normalizeUuid(id);} catch {throw new Error('InvalidInput');}
      const observed = inventories?.get(labelIdentity(resource));
      if (observed instanceof Error) throw observed;
      let paths: readonly string[];
      if (observed === undefined) {
        if (source === null) throw new Error('Unavailable');
        paths = await source.listTextPaths(db, id);
      } else {
        paths = observed.map(member => {try {validatePath(member.id);} catch {throw new Error('Unavailable');} if (member.id !== member.label) throw new Error('Unavailable'); return member.id;});
      }
      for (const path of paths) current.push(member({kind: 'manuscriptFile', resourceId: owner, path}, path, access)); break;
    }
    case 'noteGroup': {let owner; try {owner = normalizeUuid(id);} catch {throw new Error('InvalidInput');} current.push(member({kind: 'note', resourceId: owner}, '正文', access)); break;}
  }
  for (const part of current) {
    const previous = saved.find(value => key(value.resource) === key(part.resource)); if (previous !== undefined) {part.selected = previous.selected; part.access = previous.access; part.resource = structuredClone(previous.resource);}
    else if (part.resource.kind === 'structuredObject') {let portrait = false; try {portrait = (await getHeader(db, part.resource.resourceId)).kind === 'portrait';} catch {} if (portrait) {const previous = saved.find(previous => previous.resource.kind === 'paperPortrait' && previous.resource.resourceId === id); if (previous !== undefined) {part.selected = previous.selected; part.access = previous.access;}}}
  }
  applyCeiling(resource, current); return current;
}
export function groupAccess(resource: Resource): Access | null {return resource.kind === 'paperGroup' || resource.kind === 'manuscript' || resource.kind === 'noteGroup' ? resource.groupAccess : null;}
function applyCeiling(resource: Resource, values: Part[]): void {if (groupAccess(resource) === 'readOnly') for (const part of values) part.access = 'readOnly';}
export function supportsNoteAccess(group: Resource): boolean {return group.kind === 'paperGroup' || group.kind === 'noteGroup';}
export async function noteAccess(db: Connection, group: Resource, page: string, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Access | null> {
  if (!supportsNoteAccess(group)) return null; const current = await partsWithScope(db, group, null, inventories, answers, ownership), direct = current.find(part => part.selected && part.resource.kind === 'note' && part.resource.resourceId === page); if (direct) return direct.access;
  const linkCheck = "exists(select 1 from note_links l where l.source_page_id=n.id and l.source_block_id is null and l.target_kind='paper' and l.target_id=?2 and l.relation_type='derived_from')";
  for (const part of current.filter(part => part.selected)) if (part.resource.kind === 'paperNotes' && !part.resource.excludedNoteIds.includes(page)) {
    const observed = ownership?.noteOwners?.get(noteOwnerKey(group.kind, page));
    if (observed instanceof Error) throw observed;
    let row;
    try {
      row = observed !== undefined
        ? await db.get(`select exists(select 1 from note_pages n where n.id=?1 and n.status='active' and (?3 or ${linkCheck})) as owned`, [page, part.resource.resourceId, observed.includes(part.resource.resourceId) ? 1 : 0])
        : await db.get(`select exists(select 1 from note_pages n where n.id=?1 and n.status='active' and (exists(select 1 from reading_note_sources s where s.page_id=n.id and s.paper_id_snapshot=?2) or ${linkCheck})) as owned`, [page, part.resource.resourceId]);
    } catch {throw new Error('Unavailable');}
    if (Boolean(row?.owned)) return part.access;
  }
  return null;
}
function member(resource: Resource, label: string, access: Access): Part {return {resource, label, access, selected: true};}
function key(resource: Resource): string {switch (resource.kind) {case 'paperNotes': return 'notes:' + resource.resourceId; case 'structuredObject': return 'structured:' + resource.resourceId; case 'templateCatalog': return 'template-catalog:' + resource.resourceId; default: try {return Buffer.from(ResourceSerde.encode(resource)).toString();} catch {return '';}}}
export async function attachmentOverride(db: Connection, id: string, attachment: string, ownership?: OwnershipAnswers, ownerKind?: string): Promise<boolean> {
  if (ownerKind !== undefined) {
    const observed = ownership?.memberOwners?.get(memberOwnerKey(ownerKind, id, attachment));
    if (observed instanceof Error) throw observed;
    if (observed !== undefined) return observed;
  }
  let row; try {row = await db.get('select item_id from attachments where id=?1', [attachment]);} catch {throw new Error('Unavailable');} return row === undefined || row.item_id === id;
}
export async function pathAccess(resource: Resource, path: string, write: boolean, source: WritingResourceSource | null): Promise<boolean> {try {return await pathAccessWithScope(resource, path, write, source === null ? null : WritingScope.Static(source));} catch {return false;}}
export async function pathAccessWithScope(resource: Resource, path: string, write: boolean, source: WritingScope | null): Promise<boolean> {if (write && groupAccess(resource) === 'readOnly' || resource.kind !== 'manuscript') return false; try {validatePath(path);} catch {return false;} const part = resource.parts.find(part => part.resource.kind === 'manuscriptFile' && part.resource.path === path); if (part) return part.selected && (!write || part.access === 'readWrite'); const supported = source === null ? false : await source.isTextPath(path); return supported && resource.newMemberAccess !== null && (!write || resource.newMemberAccess === 'readWrite');}

// Same Core bindings used by the original in-module regression tests.
export {member};
