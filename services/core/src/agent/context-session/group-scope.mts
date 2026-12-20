// Original context_session/group_scope.rs: durable object grants resolve inventory only at use time.
import { normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import { validatePath } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../storage/connection.mts';
import type { WorkspaceResourceSource } from '../workspace-resources.mts';
import { WorkspaceScope } from '../workspace-resources.mts';
import { Error } from './error.mts';
import { isAttachmentResource, isDirectoryGroup, isFileResource, isGroupResource, isNoteCollectionResource, isSourceGroup, ResourceSerde, type Resource, type Part, type Access } from './sources.mts';
import * as catalog from './catalog.mts';
import { labelWithScope } from './resource-grants.mts';
import { labelIdentity, type LabelAnswers } from './label-questions.mts';
import type { InventoryAnswers } from './inventory-questions.mts';
import { memberOwnerKey, noteOwnerKey, type OwnershipAnswers } from './ownership-questions.mts';

export function isDynamic(resource: Resource): boolean {
  return isGroupResource(resource) && resource.newMemberAccess !== null && (resource.kind !== 'noteGroup' || resource.groupAccess !== null);
}

export function compact(resource: Resource): Resource {
  const result = structuredClone(resource);
  if (!isGroupResource(result) || result.newMemberAccess === null)
    return result;
  const sourceGroup = isSourceGroup(result);
  result.parts = result.parts.filter(part => {
    if (sourceGroup && part.resource.kind === 'note' && !part.selected) {
      return false;
    }
    const inherited = isAttachmentResource(part.resource) ? 'readOnly' : result.newMemberAccess;
    return !part.selected || part.access !== inherited || sourceGroup && part.resource.kind === 'note' || isNoteCollectionResource(part.resource) && part.resource.excludedNoteIds.length !== 0;
  }).map(part => ({ ...part, label: '权限覆盖' }));
  return result;
}

export function parts(db: Connection, resource: Resource, source: WorkspaceResourceSource | null, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Part[]> {
  return partsWithScope(db, resource, source === null ? null : WorkspaceScope.Static(source), inventories, answers, ownership);
}

export async function partsWithScope(db: Connection, resource: Resource, source: WorkspaceScope | null, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Part[]> {
  if (!isGroupResource(resource))
    throw new Error('InvalidInput');
  const id = resource.resourceId;
  const saved = resource.parts;
  const access = resource.newMemberAccess;
  await catalog.validatePartsWithScope(db, resource, id, saved, source, ownership);
  if (access === null) {
    const copied = structuredClone(saved);
    applyCeiling(resource, copied);
    return copied;
  }
  const current: Part[] = [];
  if (isSourceGroup(resource)) {
    const base = resource.kind.slice(0, -5);
    const groupLabel = answers?.get(labelIdentity(resource));
    if (groupLabel === undefined) {
      await labelWithScope(db, { kind: `${base}Metadata`, resourceId: id }, source, answers);
    } else if (groupLabel instanceof Error) {
      throw groupLabel;
    } else if (groupLabel === null)
      throw new Error('SourceUnavailable');
    current.push(member({ kind: `${base}Metadata`, resourceId: id }, '元数据', access));
    const observed = inventories?.get(labelIdentity(resource));
    if (observed instanceof Error)
      throw observed;
    const rows = observed === undefined ? [] : observed.map(row => ({ id: row.id, display_name: row.label }));
    for (const row of rows) {
      current.push(member({
        kind: base,
        resourceId: id,
        attachmentId: String(row.id),
        pageIndex: null,
      }, String(row.display_name), 'readOnly'));
    }
    current.push(member({
      kind: `${base}Notes`,
      resourceId: id,
      excludedNoteIds: [],
    }, '阅读笔记', access));
    for (const part of saved.filter(part => part.resource.kind === 'note')) {
      try {
        await labelWithScope(db, part.resource, source);
        current.push(structuredClone(part));
      } catch { /* Original legacy leaves whose source disappeared are omitted. */
        /* Original legacy leaves whose source disappeared are omitted. */
      }
    }
  } else if (isDirectoryGroup(resource)) {
    const groupLabel = answers?.get(labelIdentity(resource));
    if (groupLabel instanceof Error)
      throw groupLabel;
    if (groupLabel === null)
      throw new Error('SourceUnavailable');
    if (groupLabel === undefined && source === null) {
      throw new Error('SourceUnavailable');
    }
    let owner;
    try {
      owner = normalizeUuid(id);
    } catch {
      throw new Error('InvalidInput');
    }
    const observed = inventories?.get(labelIdentity(resource));
    if (observed instanceof Error)
      throw observed;
    let paths: readonly string[];
    if (observed === undefined) {
      if (source === null)
        throw new Error('Unavailable');
      paths = await source.listTextPaths(db, id);
    } else {
      paths = observed.map(member => {
        try {
          validatePath(member.id);
        } catch {
          throw new Error('Unavailable');
        }
        if (member.id !== member.label)
          throw new Error('Unavailable');
        return member.id;
      });
    }
    for (const path of paths) {
      current.push(member({
        kind: `${resource.kind}File`,
        resourceId: owner,
        path,
      }, path, access));
    }
  } else {
    let owner;
    try {
      owner = normalizeUuid(id);
    } catch {
      throw new Error('InvalidInput');
    }
    current.push(member({ kind: 'note', resourceId: owner }, '正文', access));
  }
  for (const part of current) {
    const previous = saved.find(value => key(value.resource) === key(part.resource));
    if (previous !== undefined) {
      part.selected = previous.selected;
      part.access = previous.access;
      part.resource = structuredClone(previous.resource);
    }
  }
  applyCeiling(resource, current);
  return current;
}

export function groupAccess(resource: Resource): Access | null {
  return isGroupResource(resource) ? resource.groupAccess : null;
}

function applyCeiling(resource: Resource, values: Part[]): void {
  if (groupAccess(resource) === 'readOnly') {
    for (const part of values)
      part.access = 'readOnly';
  }
}

export function supportsNoteAccess(group: Resource): boolean {
  return isSourceGroup(group) || group.kind === 'noteGroup';
}

export async function noteAccess(db: Connection, group: Resource, page: string, inventories?: InventoryAnswers, answers?: LabelAnswers, ownership?: OwnershipAnswers): Promise<Access | null> {
  if (!supportsNoteAccess(group))
    return null;
  const current = await partsWithScope(db, group, null, inventories, answers, ownership);
  const direct = current.find(part => part.selected && part.resource.kind === 'note' && part.resource.resourceId === page);
  if (direct)
    return direct.access;
  const linkCheck = "exists(select 1 from note_links l where l.source_page_id=n.id and l.source_block_id is null and l.target_kind not in ('note_page','reading_note','claim') and l.target_id=?2 and l.relation_type='derived_from')";
  for (const part of current.filter(part => part.selected)) {
    if (isNoteCollectionResource(part.resource) && !part.resource.excludedNoteIds.includes(page)) {
      const observed = ownership?.noteOwners?.get(noteOwnerKey(group.kind, page));
      if (observed instanceof Error)
        throw observed;
      let row;
      try {
        row = observed !== undefined
          ? await db.get(`select exists(select 1 from note_pages n where n.id=?1 and n.status='active' and (?3 or ${linkCheck})) as owned`, [page, part.resource.resourceId, observed.includes(part.resource.resourceId) ? 1 : 0])
          : await db.get(`select exists(select 1 from note_pages n where n.id=?1 and n.status='active' and (exists(select 1 from reading_note_source_snapshots s where s.page_id=n.id and s.source_id_snapshot=?2) or ${linkCheck})) as owned`, [page, part.resource.resourceId]);
      } catch {
        throw new Error('Unavailable');
      }
      if (Boolean(row?.owned))
        return part.access;
    }
  }
  return null;
}

function member(resource: Resource, label: string, access: Access): Part {
  return {
    resource,
    label,
    access,
    selected: true,
  };
}

function key(resource: Resource): string {
  if (isNoteCollectionResource(resource))
    return 'notes:' + resource.resourceId;
  if (resource.kind === 'structuredObject') {
    return 'structured:' + resource.resourceId;
  }
  if (resource.kind === 'templateCatalog') {
    return 'template-catalog:' + resource.resourceId;
  }
  try {
    return Buffer.from(ResourceSerde.encode(resource)).toString();
  } catch {
    return '';
  }
}

export async function attachmentOverride(_db: Connection, id: string, attachment: string, ownership?: OwnershipAnswers, ownerKind?: string): Promise<boolean> {
  if (ownerKind !== undefined) {
    const observed = ownership?.memberOwners?.get(memberOwnerKey(ownerKind, id, attachment));
    if (observed instanceof Error)
      throw observed;
    if (observed !== undefined)
      return observed;
  }
  return false;
}

export async function pathAccess(resource: Resource, path: string, write: boolean, source: WorkspaceResourceSource | null, ownership?: OwnershipAnswers): Promise<boolean> {
  try {
    return await pathAccessWithScope(resource, path, write, source === null ? null : WorkspaceScope.Static(source), ownership);
  } catch {
    return false;
  }
}

export async function pathAccessWithScope(resource: Resource, path: string, write: boolean, source: WorkspaceScope | null, ownership?: OwnershipAnswers): Promise<boolean> {
  if (write && groupAccess(resource) === 'readOnly' || !isGroupResource(resource) || !isDirectoryGroup(resource)) {
    return false;
  }
  try {
    validatePath(path);
  } catch {
    return false;
  }
  const part = resource.parts.find(part => isFileResource(part.resource) && part.resource.path === path);
  if (part)
    return part.selected && (!write || part.access === 'readWrite');
  let supported: boolean;
  if (source !== null) {
    supported = await source.isTextPath(path);
  } else {
    const observed = ownership?.memberOwners?.get(memberOwnerKey(resource.kind, resource.resourceId, path));
    if (observed instanceof Error)
      throw observed;
    supported = observed === true;
  }
  return supported && resource.newMemberAccess !== null && (!write || resource.newMemberAccess === 'readWrite');
}
// Same Core bindings used by the original in-module regression tests.
export { member };
