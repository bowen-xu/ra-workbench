import { toI64 } from '@research-assistant/workbench-backend-sdk/integers';
// Original context_session/sources/materialization.rs: explicit request-local workspace reader.
import type { ContextText } from '@research-assistant/agent-core/submission';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import type { AppStore } from '../../../storage/index.mts';
import { materializeIn } from '../../../notes/agent-context.mts';
import type { WorkspaceContextReader } from '../../workspace-context.mts';
import { contextScope } from '../../workspace-resources.mts';
import { Flow } from '../../../ai/structured-resource-validation/flow.mts';
import { isWorkspaceContextError } from '../../workspace-context.mts';
import type { WorkspaceContextError, ContextNeed } from '../../workspace-context.mts';
import { Error } from '../error.mts';
import { isAttachmentResource, isDirectoryGroup, isFileResource, isGroupResource, isMetadataResource, isNoteCollectionResource, isPortraitResource, isSourceGroup, ResourceSerde, type Resource } from '../sources.mts';
import * as catalog from '../catalog.mts';
import * as docling from '../docling-source.mts';
import * as group from '../group-scope.mts';
import { TEMPLATE_CATALOG_ID } from '../structured.mts';
import type { DescriptorAnswers } from '../descriptor-questions.mts';
import type { InventoryAnswers } from '../inventory-questions.mts';
import type { OwnershipAnswers } from '../ownership-questions.mts';

export class MaterializationError extends globalThis.Error {
  constructor(readonly kind: 'Source' | 'Workspace', readonly original: Error | Flow<WorkspaceContextError, ContextNeed>) {
    super(String(original));
  }
}

function workspaceFlow(value: unknown): value is Flow<WorkspaceContextError, ContextNeed> {
  if (!(value instanceof Flow))
    return false;
  const flow: Flow<unknown, unknown> = value;
  if (flow.value.kind === 'fail') {
    return isWorkspaceContextError(flow.value.failure.error);
  }
  return flow.value.kind === 'need';
}
/** Classify the actual thrown Result/Flow boundary without replacing its owner. */
export function workspaceMaterializationError(cause: unknown): MaterializationError {
  if (!workspaceFlow(cause))
    throw cause;
  return new MaterializationError('Workspace', cause);
}

export async function materialize(db: Connection, store: AppStore, resources: readonly Resource[], descriptors?: DescriptorAnswers, ownership?: OwnershipAnswers, inventories?: InventoryAnswers): Promise<ContextText[]> {
  try {
    return await materializeWithContext(db, store, resources, null, descriptors, ownership, inventories);
  } catch (cause) {
    if (cause instanceof MaterializationError) {
      throw cause.kind === 'Source' ? cause.original : new Error('SourceUnavailable');
    }
    throw cause;
  }
}

export async function materializeWithContext(db: Connection, store: AppStore, resources: readonly Resource[], workspaceReader: WorkspaceContextReader | null, descriptors?: DescriptorAnswers, ownership?: OwnershipAnswers, inventories?: InventoryAnswers): Promise<ContextText[]> {
  try {
    if (resources.length > 32)
      throw new Error('InvalidInput');
    const selected = new Set<string>();
    const context: ContextText[] = [];
    for (const resource of resources) {
      let key;
      try {
        key = Buffer.from(ResourceSerde.encode(resource)).toString();
      } catch {
        throw new Error('InvalidInput');
      }
      if (selected.has(key))
        throw new Error('InvalidInput');
      selected.add(key);
      if (isGroupResource(resource)) {
        const scope = contextScope(store.workspaceResourceSource(), workspaceReader);
        await catalog.validatePartsWithScope(db, resource, resource.resourceId, resource.parts, scope, ownership);
        const current = await group.partsWithScope(db, resource, scope, inventories, undefined, ownership);
        const ownerKind = isSourceGroup(resource) ? resource.kind.slice(0, -5) : isDirectoryGroup(resource) ? resource.kind : 'note';
        for (const part of current.filter(part => part.selected)) {
          const pieces = await materializeWithContext(db, store, [part.resource], workspaceReader, descriptors, ownership, inventories);
          for (const source of pieces) {
            let value: JsonValue;
            try {
              value = source.anchor === null ? {} : decodeJsonValue(Buffer.from(source.anchor));
            } catch {
              value = {};
            }
            if (value !== null && !isJsonObject(value)) {
              throw new TypeError('cannot index a non-object source anchor');
            }
            const anchor = {
              ...value,
              contextAccess: part.access,
              contextOwner: { kind: ownerKind, resourceId: resource.resourceId },
            };
            context.push({ ...source, anchor: Buffer.from(encodeCanonicalJsonValue(anchor)).toString() });
          }
        }
      } else if (isNoteCollectionResource(resource)) {
        context.push(...await catalog.readingNotes(db, store, resource.resourceId, resource.excludedNoteIds, ownership));
      } else if (isMetadataResource(resource) || isPortraitResource(resource) || resource.kind === 'structuredObject') {
        throw new Error('SourceUnavailable');
      } else if (resource.kind === 'templateCatalog') {
        if (resource.resourceId !== TEMPLATE_CATALOG_ID) {
          throw new Error('InvalidInput');
        }
        context.push(catalog.source(resource.resourceId, 'templateCatalog', 'Global reading template directory. Add File creates a private draft; publication requires explicit user confirmation.'));
      } else if (resource.kind === 'note') {
        let revision;
        try {
          const row = await db.get("select revision from note_pages where id=?1 and status='active'", [resource.resourceId]);
          if (row === undefined || typeof row.revision !== 'number' && typeof row.revision !== 'bigint') {
            throw new Error('SourceUnavailable');
          }
          revision = toI64(row.revision);
        } catch {
          throw new Error('SourceUnavailable');
        }
        try {
          context.push(await materializeIn(db, {
            pageId: resource.resourceId,
            expectedRevision: revision,
            blockId: null,
          }));
        } catch {
          throw new Error('SourceUnavailable');
        }
      } else if (isFileResource(resource)) {
        let pieces;
        if (workspaceReader !== null) {
          try {
            pieces = await workspaceReader.currentFile(db, store.workspaceResourceDirectory(), resource.resourceId, resource.path);
          } catch (cause) {
            throw workspaceMaterializationError(cause);
          }
        } else {
          try {
            pieces = await store.materializeCurrentWorkspaceFileIn(db, resource.resourceId, resource.path);
          } catch {
            throw new Error('SourceUnavailable');
          }
        }
        context.push(...pieces);
      } else if (isAttachmentResource(resource)) {
        context.push(...await docling.sourceDocument(db, resource.resourceId, resource.attachmentId, resource.pageIndex, descriptors, resource.kind));
      } else {
        throw new Error('SourceUnavailable');
      }
      if (context.length > 256 || context.reduce((sum, source) => sum + Buffer.byteLength(source.text), 0) > 8 * 1024 * 1024) {
        throw new Error('Budget');
      }
    }
    const seen = new Set<string>();
    return context.filter(source => {
      if (seen.has(source.sourceId))
        return false;
      seen.add(source.sourceId);
      return true;
    });
  } catch (cause) {
    if (cause instanceof Error)
      throw new MaterializationError('Source', cause);
    throw cause;
  }
}
