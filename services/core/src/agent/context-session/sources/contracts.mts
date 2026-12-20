// Open structural context_session resource contracts; sole Resource/Part/Access Serde producer.
import { defineSerde, normalizeUuid, readShape, SerdeError, type Field, type Serde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export type Access = 'readOnly' | 'readWrite';

export interface GroupResource {
  kind: string;
  resourceId: string;
  parts: Part[];
  newMemberAccess: Access | null;
  groupAccess: Access | null;
}

export interface NoteCollectionResource {
  kind: string;
  resourceId: string;
  excludedNoteIds: string[];
}

export interface FileResource {
  kind: string;
  resourceId: string;
  path: string;
}

export interface AttachmentResource {
  kind: string;
  resourceId: string;
  attachmentId: string | null;
  pageIndex: number | null;
}

export interface ManagedResource {
  kind: string;
  resourceId: string;
  access: Access | null;
}

export interface NoteResource {
  kind: 'note';
  resourceId: string;
}

export interface SimpleResource {
  kind: string;
  resourceId: string;
}
export type Resource = GroupResource | NoteCollectionResource | FileResource | AttachmentResource | ManagedResource | NoteResource | SimpleResource;

export interface Part {
  resource: Resource;
  label: string;
  selected: boolean;
  access: Access;
}

export interface Selection {
  resource: Resource;
  label: string;
}
export type ResourceKind = string;
const KIND_TOKEN = /^[a-z][a-zA-Z0-9_-]{0,63}$/u;

export function isValidResourceKind(kind: unknown): kind is string {
  return typeof kind === 'string' && KIND_TOKEN.test(kind);
}

export function isGroupResource(resource: Resource): resource is GroupResource {
  return 'parts' in resource && Array.isArray(resource.parts);
}

export function isSourceGroup(resource: Resource): boolean {
  return isGroupResource(resource) && resource.kind.endsWith('Group') && resource.kind !== 'noteGroup';
}

export function isDirectoryGroup(resource: Resource): boolean {
  return isGroupResource(resource) && !resource.kind.endsWith('Group');
}

export function isNoteCollectionResource(resource: Resource): resource is NoteCollectionResource {
  return 'excludedNoteIds' in resource && Array.isArray(resource.excludedNoteIds);
}

export function isFileResource(resource: Resource): resource is FileResource {
  return 'path' in resource && typeof resource.path === 'string';
}

export function isAttachmentResource(resource: Resource): resource is AttachmentResource {
  return 'attachmentId' in resource;
}

export function isMetadataResource(resource: Resource): boolean {
  return !isGroupResource(resource) && resource.kind.endsWith('Metadata');
}

export function isPortraitResource(resource: Resource): boolean {
  return !isGroupResource(resource) && resource.kind.endsWith('Portrait');
}

export function isManagedResource(resource: Resource): resource is ManagedResource {
  return resource.kind === 'structuredObject'
    || resource.kind === 'templateCatalog'
    || ('access' in resource && !isGroupResource(resource));
}

export function isPrimarySourceLeaf(resource: Resource): resource is AttachmentResource {
  return isAttachmentResource(resource) && !isGroupResource(resource);
}
export const AccessSerde = defineSerde<Access>({
  kind: 'enum',
  variants: ['readOnly', 'readWrite'].map(name => ({
    name,
    shape: { kind: 'unit' },
    unit: true,
  })),
});
const stringShape: Shape = { kind: 'string' };
const structure = (fields: Record<string, Field>): Shape => ({
  kind: 'struct',
  denyUnknown: true,
  fields,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key))
      throw new SerdeError();
  }
}

function readAccessOption(value: unknown): Access | null {
  if (value === undefined || value === null)
    return null;
  if (value !== 'readOnly' && value !== 'readWrite')
    throw new SerdeError();
  return value;
}

function readU32Option(value: unknown): number | null {
  if (value === undefined || value === null)
    return null;
  if (typeof value === 'bigint') {
    if (value < 0n || value > 0xffffffffn)
      throw new SerdeError();
    return Number(value);
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 4294967295) {
    throw new SerdeError();
  }
  return value;
}

function readString(value: unknown): string {
  if (typeof value !== 'string')
    throw new SerdeError();
  return value;
}

function readUuid(value: unknown): string {
  if (typeof value !== 'string')
    throw new SerdeError();
  try {
    return normalizeUuid(value);
  } catch {
    throw new SerdeError();
  }
}

function readPart(value: unknown): Part {
  return readShape(PartSerde.shape, value) as Part;
}

function readResource(value: unknown): Resource {
  if (!isRecord(value))
    throw new SerdeError();
  const kind = value.kind;
  if (!isValidResourceKind(kind))
    throw new SerdeError();
  const has = (field: string) => Object.hasOwn(value, field);
  if (has('parts')) {
    checkKeys(value, ['kind', 'resourceId', 'parts', 'newMemberAccess', 'groupAccess']);
    const resourceId = readString(value.resourceId);
    if (!Array.isArray(value.parts))
      throw new SerdeError();
    const parts = value.parts.map(readPart);
    return {
      kind,
      resourceId,
      parts,
      newMemberAccess: readAccessOption(value.newMemberAccess),
      groupAccess: readAccessOption(value.groupAccess),
    };
  }
  if (kind === 'note') {
    checkKeys(value, ['kind', 'resourceId']);
    return { kind: 'note', resourceId: readUuid(value.resourceId) };
  }
  if (kind === 'structuredObject' || kind === 'templateCatalog' || has('access')) {
    checkKeys(value, ['kind', 'resourceId', 'access']);
    return {
      kind,
      resourceId: readString(value.resourceId),
      access: readAccessOption(value.access),
    };
  }
  if (has('excludedNoteIds') || kind.endsWith('Notes')) {
    checkKeys(value, ['kind', 'resourceId', 'excludedNoteIds']);
    if (!Array.isArray(value.excludedNoteIds))
      throw new SerdeError();
    return {
      kind,
      resourceId: readString(value.resourceId),
      excludedNoteIds: value.excludedNoteIds.map(readString),
    };
  }
  if (has('path') || kind.endsWith('File')) {
    checkKeys(value, ['kind', 'resourceId', 'path']);
    return {
      kind,
      resourceId: readUuid(value.resourceId),
      path: readString(value.path),
    };
  }
  if (kind.endsWith('Metadata') || kind.endsWith('Portrait')) {
    checkKeys(value, ['kind', 'resourceId']);
    return { kind, resourceId: readString(value.resourceId) };
  }
  checkKeys(value, ['kind', 'resourceId', 'attachmentId', 'pageIndex']);
  const attachmentId = value.attachmentId === undefined || value.attachmentId === null ? null : readString(value.attachmentId);
  const pageIndex = readU32Option(value.pageIndex);
  return {
    kind,
    resourceId: readString(value.resourceId),
    attachmentId,
    pageIndex,
  };
}

function writePart(part: Part): JsonValue {
  return {
    resource: writeResource(part.resource),
    label: part.label,
    selected: part.selected,
    access: part.access,
  };
}

function writeResource(value: unknown): JsonValue {
  if (!isRecord(value) || !isValidResourceKind(value.kind) || typeof value.resourceId !== 'string') {
    throw new SerdeError();
  }
  const resource = value as unknown as Resource;
  if (isGroupResource(resource)) {
    const out: Record<string, JsonValue> = {
      kind: resource.kind,
      resourceId: resource.resourceId,
      parts: resource.parts.map(writePart),
    };
    if (resource.newMemberAccess !== null) {
      out.newMemberAccess = resource.newMemberAccess;
    }
    if (resource.groupAccess !== null)
      out.groupAccess = resource.groupAccess;
    return out;
  }
  if (resource.kind === 'note') {
    return { kind: 'note', resourceId: readUuid(resource.resourceId) };
  }
  if (isManagedResource(resource)) {
    const out: Record<string, JsonValue> = { kind: resource.kind, resourceId: resource.resourceId };
    if (resource.access !== null)
      out.access = resource.access;
    else if (resource.kind !== 'structuredObject' && resource.kind !== 'templateCatalog')
      out.access = 'readOnly';
    return out;
  }
  if (isNoteCollectionResource(resource)) {
    return {
      kind: resource.kind,
      resourceId: resource.resourceId,
      excludedNoteIds: [...resource.excludedNoteIds],
    };
  }
  if (isFileResource(resource)) {
    return {
      kind: resource.kind,
      resourceId: readUuid(resource.resourceId),
      path: resource.path,
    };
  }
  if (isMetadataResource(resource) || isPortraitResource(resource)) {
    return { kind: resource.kind, resourceId: resource.resourceId };
  }
  if (isAttachmentResource(resource)) {
    const out: Record<string, JsonValue> = { kind: resource.kind, resourceId: resource.resourceId };
    if (resource.attachmentId !== null)
      out.attachmentId = resource.attachmentId;
    if (resource.pageIndex !== null)
      out.pageIndex = resource.pageIndex;
    return out;
  }
  return { kind: resource.kind, resourceId: resource.resourceId };
}
export const ResourceSerde: Serde<Resource> = defineSerde<Resource>({
  kind: 'custom',
  read: readResource,
  write: writeResource,
});
export const PartSerde: Serde<Part> = defineSerde<Part>(structure({
  resource: { shape: { kind: 'ref', resolve: () => ResourceSerde.shape } },
  label: { shape: stringShape },
  selected: { shape: { kind: 'bool' } },
  access: { shape: AccessSerde.shape },
}));
export const SelectionSerde = defineSerde<Selection>(structure({
  resource: { shape: ResourceSerde.shape },
  label: { shape: stringShape }
}));
