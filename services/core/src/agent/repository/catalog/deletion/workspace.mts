// Original catalog/deletion/workspace.rs, c54f796: immutable SQL metadata; real WorkspaceStore owns physical discard.
import { realpath } from 'node:fs/promises';
import { parse as parseUuid, stringify as stringifyUuid } from '../../../../runtime/uuid.mts';
import { CatalogError, ConversationDeletionError, type ConversationId, type ConversationDeletionRequest as Request } from '@research-assistant/agent-core/conversation';
import { WorkspaceManifestSerde, type WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { Connection } from '../../../../storage/connection.mts';
import { WorkspaceStore, LeaseError, type WorkspaceLease } from '../../../workspace.mts';
import { DeletionSqlError, workspaceFailure } from '../deletion.mts';

export interface WorkspaceRow {
  readonly request: string;
  readonly turn: string;
  readonly context: string;
  readonly workspaceResource: string;
  readonly lease: string;
  readonly manifest_hash: string;
  readonly manifest: string;
  readonly policy: string;
  readonly state: string;
}

export async function workspaces(db: Connection, conversation: ConversationId): Promise<WorkspaceRow[]> {
  try {
    return (await db.all('select request_id,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json,policy,state from agent_execution_workspaces where conversation_id=?1 order by request_id', [conversation])).map(row => ({
      request: String(row.request_id),
      turn: String(row.turn_id),
      context: String(row.context_snapshot_id),
      workspaceResource: String(row.resource_id),
      lease: String(row.lease_id),
      manifest_hash: String(row.manifest_hash),
      manifest: String(row.manifest_json),
      policy: String(row.policy),
      state: String(row.state),
    }));
  } catch (cause) {
    throw new DeletionSqlError('Sql', cause);
  }
}
const identity = (row: WorkspaceRow, request: Request): WorkspaceIdentity => {
  try {
    const manifest = WorkspaceManifestSerde.decode(Buffer.from(row.manifest));
    return {
      conversation_id: request.conversation_id,
      turn_id: stringifyUuid(parseUuid(row.turn)),
      environment_id: manifest.identity.environment_id,
      lease_id: stringifyUuid(parseUuid(row.lease)),
    };
  } catch {
    throw new ConversationDeletionError(new CatalogError('Corrupt'));
  }
};

export async function purgeWorkspaceFiles(rows: readonly WorkspaceRow[], request: Request, root: string | null): Promise<void> {
  if (rows.length === 0)
    return;
  const fail = (kind: Parameters<typeof workspaceFailure>[1], cause: string) => workspaceFailure(request.request_id, kind, 'delete-workspace-discard', cause);
  if (root === null)
    throw fail('Unavailable', 'workspace_directory_unavailable');
  if (process.platform === 'win32') {
    throw fail('Unavailable', 'workspace_discard_platform_unavailable');
  }
  const identities = rows.map(row => identity(row, request));
  let canonical;
  try {
    canonical = await realpath(root);
  } catch (cause) {
    const code = cause !== null && typeof cause === 'object' && 'code' in cause ? cause.code : null;
    throw fail('Unavailable', code === 'ENOENT' ? 'workspace_root_not_found' : code === 'EACCES' || code === 'EPERM' ? 'workspace_root_permission_denied' : 'workspace_root_unavailable');
  }
  let store;
  try {
    store = await WorkspaceStore.open(canonical, () => { });
  } catch {
    throw fail('Unavailable', 'workspace_store_unavailable');
  }
  let cleaned = false;
  try {
    for (const item of identities) {
      try {
        await store.discard(item);
      } catch (cause) {
        if (cause instanceof LeaseError && cause.code === 'Busy' && !cleaned) {
          throw new ConversationDeletionError(new CatalogError('Busy'));
        }
        throw fail(cleaned ? 'Partial' : 'ExternalUnknown', cause instanceof LeaseError && cause.code === 'Busy' ? 'workspace_discard_partial_busy' : cause instanceof LeaseError && cause.code === 'Conflict' ? 'workspace_discard_conflict' : cause instanceof LeaseError && cause.code === 'Incomplete' ? 'workspace_discard_incomplete' : 'workspace_discard_unconfirmed');
      }
      cleaned = true;
    }
  } finally {
    await store.close();
  }
}

export async function holdWorkspaceFiles(rows: readonly WorkspaceRow[], request: Request, root: string | null): Promise<WorkspaceLease[]> {
  if (rows.length === 0)
    return [];
  if (root === null) {
    throw new ConversationDeletionError(new CatalogError('Unavailable'));
  }
  let canonical, store;
  try {
    canonical = await realpath(root);
    store = await WorkspaceStore.open(canonical, () => { });
  } catch {
    throw new ConversationDeletionError(new CatalogError('Unavailable'));
  }
  const held: WorkspaceLease[] = [];
  const map = (cause: unknown) => new ConversationDeletionError(new CatalogError(cause instanceof LeaseError && ['Busy', 'Incomplete'].includes(cause.code) ? 'Busy' : cause instanceof LeaseError && ['Conflict', 'Invalid'].includes(cause.code) ? 'Conflict' : 'Unavailable'));
  try {
    for (const row of rows) {
      const item = identity(row, request);
      let state;
      try {
        state = await store.discardState(item);
      } catch {
        throw new ConversationDeletionError(new CatalogError('Unavailable'));
      }
      if (state === 'Complete') {
        try {
          await store.discard(item);
        } catch (cause) {
          throw map(cause);
        }
        continue;
      }
      try {
        held.push(await store.restore(item));
      } catch (cause) {
        throw map(cause);
      }
    }
    return held;
  } catch (cause) {
    for (const lease of held.reverse())
      await lease[Symbol.asyncDispose]();
    throw cause;
  } finally {
    await store.close();
  }
}
