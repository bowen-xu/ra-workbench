import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original resource_tools/source_link.rs: public application addresses, no local paths/parse IDs.
import { parse, format } from '@research-assistant/agent-core/text-patch/address';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isAttachmentResource, isDirectoryGroup, isFileResource, isManagedResource, type Resource } from '../sources.mts';
import type { Entry } from '../resource-tools.mts';

export function address(entry: Entry): string | null {
  return addressFor(entry.resource, entry.identity.anchor);
}

function anchorSourceUrl(anchor: string | null): string | null {
  if (anchor === null) return null;
  try {
    const value = decodeJsonValue(Buffer.from(anchor));
    if (value === null || !isJsonObject(value) || typeof value.sourceUrl !== 'string') {
      return null;
    }
    return format(parse(value.sourceUrl));
  } catch {
    return null;
  }
}

export function addressFor(resource: Resource | null, anchor: string | null): string | null {
  if (resource?.kind === 'structuredObject' || resource?.kind === 'templateCatalog') {
    try {
      const value = anchor === null ? null : decodeJsonValue(Buffer.from(anchor));
      return value !== null && isJsonObject(value) && typeof value.sourceUrl === 'string' ? value.sourceUrl : null;
    } catch {
      return null;
    }
  }
  if (resource === null) {
    return anchorSourceUrl(anchor);
  }
  const explicitAnchorUrl = anchorSourceUrl(anchor);
  let parts: string[];
  if (isAttachmentResource(resource)) {
    parts = ['library', resource.resourceId, ...(resource.attachmentId === null ? [] : [resource.attachmentId])];
  } else if (isFileResource(resource)) {
    parts = ['writings', resource.resourceId, ...resource.path.split('/')];
  } else if (resource.kind === 'note' || resource.kind === 'noteGroup') {
    parts = ['notes', resource.resourceId];
  } else if (isDirectoryGroup(resource)) {
    parts = ['writings', resource.resourceId];
  } else if (isManagedResource(resource)) {
    if (explicitAnchorUrl !== null) {
      return explicitAnchorUrl;
    }
    parts = ['assets', resource.kind, resource.resourceId];
  } else {
    parts = ['library', resource.resourceId];
  }
  return format(parts);
}
