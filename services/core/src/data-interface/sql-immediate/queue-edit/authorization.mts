import type {Connection} from '../../../storage/connection.mts';
import type {QueueScopeTargetObservation} from '../../../notes/linked-source-questions.mts';
import {SqlRepositoryError} from '../../../agent/repository/sql-error.mts';
import {QueueStorageError} from '../../../agent/repository/input-queue/error.mts';
import type {QueueEditIntent} from './types.mts';
export type {QueueScopeTargetObservation};
const QUERIES = [
  "select exists(select 1 from agent_conversations c where c.id=?1 and c.archived=0 and not exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind not in ('note', 'readingNote')))",
  // A scope a package provides is bound to the active conversation; whether the resource may still host a session is its package's answer, asked before the operation.
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_id=?2 and b.resource_kind not in ('note', 'readingNote') and c.archived=0)",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind=?2 and b.resource_id=?3 and c.archived=0)",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=b.resource_id where b.conversation_id=?1 and b.resource_kind='note' and b.resource_id=?2 and c.archived=0 and n.status='active' and not exists(select 1 from reading_note_sources s where s.page_id=n.id))",
  "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join reading_note_sources s on s.block_id=b.resource_id join note_pages n on n.id=s.page_id where b.conversation_id=?1 and b.resource_kind='readingNote' and b.resource_id=?2 and c.archived=0 and n.status='active')"
] as const;
const OBSERVED_NOTE_QUERY = "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=b.resource_id where b.conversation_id=?1 and b.resource_kind='note' and b.resource_id=?2 and c.archived=0 and n.status='active' and ?3=0)";
const OBSERVED_READING_NOTE_QUERY = "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id join note_pages n on n.id=?3 where b.conversation_id=?1 and b.resource_kind='readingNote' and b.resource_id=?2 and c.archived=0 and n.status='active')";
export async function authorize(database: Connection, intent: QueueEditIntent, observedTarget?: QueueScopeTargetObservation): Promise<void> {
  const scope = intent.scope;
  let sql: string; let params: readonly unknown[];
  if (!('resourceId' in scope)) {
    sql = QUERIES[0]; params = [intent.conversationId];
  } else switch (scope.kind) {
    case 'workspace': sql = QUERIES[1]; params = [intent.conversationId, scope.resourceId]; break;
    case 'note':
      if (observedTarget?.kind === 'page') {sql = OBSERVED_NOTE_QUERY; params = [intent.conversationId, scope.resourceId, observedTarget.isSourced ? 1 : 0];}
      else {sql = QUERIES[3]; params = [intent.conversationId, scope.resourceId];}
      break;
    case 'readingNote':
      if (observedTarget?.kind === 'reading') {sql = OBSERVED_READING_NOTE_QUERY; params = [intent.conversationId, scope.resourceId, observedTarget.pageId];}
      else {sql = QUERIES[4]; params = [intent.conversationId, scope.resourceId];}
      break;
    default: sql = QUERIES[2]; params = [intent.conversationId, scope.kind, scope.resourceId]; break;
  }
  let allowed: boolean;
  try {const row = await database.get(sql, ...params); const value = row === undefined ? undefined : Object.values(row)[0]; allowed = value === 1 || value === 1n;}
  catch (cause) {if (!(cause instanceof Error)) throw cause; throw SqlRepositoryError.sql<QueueStorageError>(cause);}
  if (!allowed) throw SqlRepositoryError.domain(new QueueStorageError('Closed'));
}
