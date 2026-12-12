// Original catalog/deletion/publication.rs, c54f796: replayable pure SQL body, no file/process effects.
import { CatalogError, ConversationDeletionError, type ConversationDeletionRequest as Request } from '@research-assistant/agent-core/conversation';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../storage/connection.mts';
import { bindingKind, bindingTargetQuery, decode } from '../../catalog.mts';
import { DeletionSqlError, replaySql, checkSummary, type PreparedDeletion } from '../deletion.mts';
import { workspaces } from './workspace.mts';

const domain = (value: CatalogError | ConversationDeletionError) => new DeletionSqlError('Domain', value instanceof ConversationDeletionError ? value : new ConversationDeletionError(value));

export async function deleteIn(db: Connection, prepared: PreparedDeletion): Promise<void> {
  const request = prepared.value;
  try {
    if (!ownedValueEqual(await workspaces(db, request.conversation_id), prepared.workspaces)) {
      throw domain(new CatalogError('Conflict'));
    }
    await checkStateSql(db, request);
    if (request.force) {
      await db.run('insert into agent_force_delete_markers(conversation_id,request_id) values(?1,?2)', [request.conversation_id, request.request_id]);
    }
    if (await replaySql(db, request, prepared.hash) !== null) {
      throw domain(new CatalogError('Conflict'));
    }
    const id = request.conversation_id;
    if (request.force)
      await purgeRetainedRows(db, id);
    await db.run('insert into agent_conversation_deletions(request_id,conversation_id,request_hash) values(?1,?2,?3)', [request.request_id, id, prepared.hash]);
    if (BigInt((await db.run('delete from agent_conversations where id=?1', [id])).changes) !== 1n) {
      throw domain(new CatalogError('Conflict'));
    }
    if (request.force) {
      await db.run('delete from agent_force_delete_markers where conversation_id=?1 and request_id=?2', [id, request.request_id]);
    }
  } catch (cause) {
    throw cause instanceof DeletionSqlError ? cause : new DeletionSqlError('Sql', cause);
  }
}

async function purgeRetainedRows(db: Connection, id: string): Promise<void> {
  await db.run('delete from agent_fork_turn_sources where conversation_id=?1 or source_conversation_id=?1', [id]);
  await db.run('delete from agent_conversation_forks where child_id=?1 or parent_id=?1', [id]);
  await db.run('delete from agent_subtasks where child_conversation_id=?1 or parent_conversation_id=?1', [id]);
  await db.run('delete from agent_execution_workspaces where conversation_id=?1', [id]);
  await db.run('delete from agent_workspace_discards where conversation_id=?1', [id]);
}

export async function checkStateSql(db: Connection, request: Request): Promise<void> {
  const id = request.conversation_id;
  try {
    const row = await db.get('select id,title,archived,durable_count,created_at,updated_at,exists(select 1 from agent_internal_conversation_bindings internal where internal.conversation_id=c.id) as internal from agent_conversations c where id=?1 and (?2 is null or exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind=?2 and b.resource_id=?3))', [id, request.binding === null ? null : bindingKind(request.binding.kind), request.binding?.resourceId ?? null]);
    if (row === undefined)
      throw domain(new CatalogError('NotFound'));
    try {
      checkSummary(decode(row), request);
    } catch (cause) {
      if (!(cause instanceof CatalogError) && !(cause instanceof ConversationDeletionError)) {
        throw cause;
      }
      throw domain(cause);
    }
    for (const [query, reason] of [
      [
        "select exists(select 1 from agent_conversation_forks where parent_id=?1) or exists(select 1 from agent_fork_turn_sources where source_conversation_id=?1) as retained",
        "branchHistory",
      ],
      [
        "select exists(select 1 from agent_execution_workspaces where conversation_id=?1) as retained",
        "executionWorkspace",
      ],
    ] as const) {
      if ((await db.get(query, [id]))?.retained && !request.force) {
        throw domain(new ConversationDeletionError(reason));
      }
    }
  } catch (cause) {
    throw cause instanceof DeletionSqlError ? cause : new DeletionSqlError('Sql', cause);
  }
}
