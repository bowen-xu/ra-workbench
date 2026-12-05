import type {Connection} from '../../../storage/connection.mts';
import {SqlRepositoryError} from '../../../agent/repository/sql-error.mts';
import {QueueStorageError} from '../../../agent/repository/input-queue/error.mts';
import type {QueueEditIntent} from './types.mts';
const QUERIES = [
  "select exists(select 1 from agent_conversations c where c.id=?1 and c.archived=0 and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind='manuscript'))",
  // A scope a package provides is bound to the active conversation; whether the resource may still host a session is its package's answer, asked before the operation.
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind='manuscript' and b.resource_id=?2 and c.archived=0)",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind='paper' and b.resource_id=?2 and c.archived=0)",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=b.resource_id where b.conversation_id=?1 and b.resource_kind='note' and b.resource_id=?2 and c.archived=0 and n.status='active' and not exists(select 1 from reading_note_sources s where s.page_id=n.id))",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join reading_note_sources s on s.block_id=b.resource_id join note_pages n on n.id=s.page_id where b.conversation_id=?1 and b.resource_kind='readingNote' and b.resource_id=?2 and c.archived=0 and n.status='active')"
] as const;
export async function authorize(database: Connection, intent: QueueEditIntent): Promise<void> {
  const scope = intent.scope;
  let sql: string; let resource: string | undefined;
  switch (scope.kind) {
    case 'context': sql = QUERIES[0]; break;
    case 'manuscript': sql = QUERIES[1]; resource = scope.manuscriptId; break;
    case 'paper': sql = QUERIES[2]; resource = scope.paperId; break;
    case 'note': sql = QUERIES[3]; resource = scope.resourceId; break;
    case 'readingNote': sql = QUERIES[4]; resource = scope.resourceId; break;
  }
  let allowed: boolean;
  try {const row = await database.get(sql, ...(resource === undefined ? [intent.conversationId] : [intent.conversationId, resource])); const value = row === undefined ? undefined : Object.values(row)[0]; allowed = value === 1 || value === 1n;}
  catch (cause) {if (!(cause instanceof Error)) throw cause; throw SqlRepositoryError.sql<QueueStorageError>(cause);}
  if (!allowed) throw SqlRepositoryError.domain(new QueueStorageError('Closed'));
}
