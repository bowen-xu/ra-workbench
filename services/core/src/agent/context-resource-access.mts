/** Shared fail-closed context authorization matcher for plugin tools and plugin text resources. */
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import {
  isAttachmentResource,
  isFileResource,
  isGroupResource,
  isManagedResource,
  isNoteCollectionResource,
  type Access,
  type Resource,
} from './context-session/sources/contracts.mts';
import { resource as decodeGrantResource } from './context-session/resource-grants.mts';

export type ContextAccessLevel = 'none' | 'readOnly' | 'readWrite';

export interface ContextResourceAccessQuery {
  /** Exact context resource kind when checking a typed plugin tool (e.g. 'diagram').
   *  Omit when checking a plugin-backed text resource resolved by target/owner/catalog ID. */
  readonly kind?: string | null;
  readonly resourceId: string;
  readonly ownerId?: string | null;
  readonly catalogId?: string | null;
  /** Resources created earlier in the same turn (keyed by `${kind}\0${resourceId}` or `*\0${resourceId}`). */
  readonly turnCreatedKeys?: ReadonlySet<string>;
}

const RANK: Record<ContextAccessLevel, number> = {
  none: 0,
  readOnly: 1,
  readWrite: 2,
};

function higher(a: ContextAccessLevel, b: ContextAccessLevel): ContextAccessLevel {
  return RANK[b] > RANK[a] ? b : a;
}

function parseAnchor(raw: string | null): Readonly<Record<string, JsonValue>> | null {
  if (raw === null) return null;
  try {
    const parsed = decodeJsonValue(Buffer.from(raw));
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function anchorAccess(anchor: Readonly<Record<string, JsonValue>>): Access {
  return anchor.contextAccess === 'readWrite' ? 'readWrite' : 'readOnly';
}

function isStandaloneWritableCandidate(resource: Resource): boolean {
  if (isGroupResource(resource) || isAttachmentResource(resource) || isFileResource(resource) || isNoteCollectionResource(resource)) {
    return false;
  }
  return isManagedResource(resource);
}

/** Resolves the highest context access level ('none' | 'readOnly' | 'readWrite') granted
 *  for a target resource in the frozen `SubmissionRecord.input.context`. */
export function resolveContextResourceAccess(
  record: SubmissionRecord,
  query: ContextResourceAccessQuery,
): ContextAccessLevel {
  const { kind, resourceId, ownerId, catalogId, turnCreatedKeys } = query;
  if (turnCreatedKeys !== undefined) {
    if (
      (kind != null && turnCreatedKeys.has(`${kind}\0${resourceId}`))
      || turnCreatedKeys.has(`*\0${resourceId}`)
      || (ownerId != null && turnCreatedKeys.has(`*\0${ownerId}`))
    ) {
      return 'readWrite';
    }
  }

  let best: ContextAccessLevel = 'none';
  let hasExplicitOwnerConfig = false;
  let hasImplicitBoundWorkspace = false;
  for (const source of record.input.context) {
    const anchor = parseAnchor(source.anchor);
    if (anchor === null) continue;
    const selected = decodeGrantResource(source);
    const granted = anchorAccess(anchor);

    if (catalogId != null) {
      if (selected?.kind === 'templateCatalog' && selected.resourceId === catalogId) {
        best = higher(best, granted);
      }
      continue;
    }

    // 1. Exact kind + resourceId lookup (used by PluginTools resourceAccess).
    if (kind != null) {
      const owner = isJsonObject(anchor.contextOwner) ? anchor.contextOwner : null;
      if (owner !== null && owner.kind === kind && owner.resourceId === resourceId) {
        hasExplicitOwnerConfig = true;
        best = higher(best, granted);
      }
      if (selected === null) {
        if (anchor.supplementalContext !== true && source.kind === kind && anchor.workspaceId === resourceId) {
          hasImplicitBoundWorkspace = true;
        }
        continue;
      }
      if (selected.kind === kind && selected.resourceId === resourceId) {
        hasExplicitOwnerConfig = true;
        best = higher(best, granted);
      } else if (isGroupResource(selected)) {
        const ceiling = selected.groupAccess === 'readOnly' ? 'readOnly' : 'readWrite';
        for (const part of selected.parts) {
          if (part.selected && part.resource.kind === kind && part.resource.resourceId === resourceId) {
            best = higher(best, ceiling === 'readOnly' ? 'readOnly' : part.access);
          }
        }
      }
      continue;
    }

    if (selected === null) continue;

    // 2. Managed text resource lookup (used by PluginTextBackend).
    if (isStandaloneWritableCandidate(selected)) {
      if (selected.resourceId === resourceId) {
        best = higher(best, granted);
      } else if (ownerId != null && selected.resourceId === ownerId) {
        best = higher(best, granted);
      }
      continue;
    }

    if (isGroupResource(selected)) {
      const ceiling: Access = selected.groupAccess === 'readOnly' ? 'readOnly' : 'readWrite';
      let matchedPart = false;
      for (const part of selected.parts) {
        if (part.resource.kind === 'structuredObject' && part.resource.resourceId === resourceId) {
          matchedPart = true;
          if (part.selected) {
            best = higher(best, ceiling === 'readOnly' ? 'readOnly' : part.access);
          }
        }
      }
      if (!matchedPart && ownerId != null && selected.resourceId === ownerId && selected.newMemberAccess !== null) {
        const inherited: Access = ceiling === 'readOnly' ? 'readOnly' : selected.newMemberAccess;
        best = higher(best, inherited);
      }
    }
  }
  if (kind != null && !hasExplicitOwnerConfig && hasImplicitBoundWorkspace) {
    return 'readWrite';
  }
  return best;
}

export function turnCreatedKey(kind: string | null, resourceId: string): string {
  return `${kind ?? '*'}\0${resourceId}`;
}
