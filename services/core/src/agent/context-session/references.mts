// Original context_session/references.rs: composer identity resolves only against frozen application sources.
import type { UserInput } from '@research-assistant/agent-api';
import type { ContextText } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import type { WorkspaceContextReader } from '../workspace-context.mts';
import { contextScope } from '../workspace-resources.mts';
import { Error } from './error.mts';
import { ResourceSerde, materializeWithContext, MaterializationError } from './sources.mts';
import { resource, grantsWithScope, noteReference } from './resource-grants.mts';
import { addressFor } from './resource-tools/source-link.mts';
import type { LabelAnswers } from './label-questions.mts';
import type { InventoryAnswers } from './inventory-questions.mts';
import type { OwnershipAnswers } from './ownership-questions.mts';

export async function resolveWithContext(db: Connection, store: AppStore, input: UserInput[], context: readonly ContextText[], writing: WorkspaceContextReader | null, labels?: LabelAnswers, inventories?: InventoryAnswers, origins?: ReadonlyMap<string, string>, ownership?: OwnershipAnswers): Promise<void> {
  for (const [index, item] of input.entries()) {
    if (item.type !== 'mention' || item.target.kind !== 'file' || !item.target.sourceId.startsWith('context:')) {
      continue;
    }
    let selected;
    try {
      selected = ResourceSerde.decode(Buffer.from(item.target.sourceId.slice(8)));
    } catch {
      continue;
    }
    let frozen: ContextText;
    try {
      const grants = await grantsWithScope(db, [selected], contextScope(store.workspaceResourceSource(), writing), labels, inventories, undefined, ownership);
      const first = grants[0];
      const saved = first === undefined ? undefined : context.find(source => source.sourceId === first.sourceId);
      if (saved !== undefined) {
        frozen = saved;
      } else if (selected.kind === 'note') {
        const reference = await noteReference(db, context, selected.resourceId, inventories, origins, labels, ownership);
        if (reference === null)
          throw new Error('SourceUnavailable');
        frozen = reference;
      } else {
        const pieces = await materializeWithContext(db, store, [selected], writing);
        const first = pieces[0];
        if (first === undefined)
          throw new Error('SourceUnavailable');
        const saved = context.find(source => source.sourceId === first.sourceId);
        if (saved === undefined)
          throw new Error('ConfirmationMismatch');
        frozen = saved;
      }
    } catch (cause) {
      const error = cause instanceof Error ? new MaterializationError('Source', cause) : cause;
      if (error instanceof MaterializationError && error.kind === 'Source' && error.original instanceof Error && ['Unavailable', 'Budget', 'NativeCatalogUnavailable'].includes(error.original.kind)) {
        throw error;
      }
      if (error instanceof MaterializationError && error.kind === 'Workspace') {
        const flow = error.original;
        if (flow.kind === 'fail' && ['original', 'nativeRejection'].includes(flow.failure.cause.kind)) {
          continue;
        }
        throw error;
      }
      continue;
    }
    const [sourceId, resourceId, sourceUrl] = frozenFileBinding(frozen);
    input[index] = { ...item, target: {
        ...item.target,
        sourceId,
        resourceId,
        sourceUrl,
      } };
  }
}

export function frozenFileBinding(source: ContextText): readonly [string, string, string | null] {
  return [source.sourceId, source.resourceId, addressFor(resource(source), source.anchor)];
}
